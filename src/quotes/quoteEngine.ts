import { isDeepStrictEqual } from "node:util";

import { parseAgentWalletSelectedQuoteEconomics } from "../agentWallet/allQuotesResponse.js";
import { classifyAgentWalletQuoteFailure } from "../agentWallet/failureClassifier.js";
import type { AgentWalletQuoteGateway } from "../agentWallet/gateway.js";
import type { AgentWalletQuoteStrategy } from "../agentWallet/quoteStrategy.js";
import {
  decimalToRawAmountExact,
  isBoundedUnsignedDecimalString,
  isUint256Amount,
  parseUint256DecimalString,
} from "../domain/decimal.js";
import { SweepDustError } from "../domain/errors.js";
import type {
  DustBalance,
  AgentWalletGasEconomics,
  NativeBalance,
  NormalizedQuote,
  SweepPolicy,
  HexAddress,
} from "../domain/types.js";
import { addDecimalStrings, compareDecimalStrings } from "../planner/profitability.js";
import { areNativeTokenSymbolsEquivalentForChain, supportedChainById } from "../config/chains.js";
import { DEFAULT_MAX_SLIPPAGE_PERCENT, DEFAULT_SLIPPAGE_PERCENT } from "../config/slippage.js";

type Clock = () => number;

const localAgentWalletQuoteFreshnessSeconds = 5 * 60;
const minimumProviderQuoteReviewWindowSeconds = 60;

export class QuoteEngine {
  private readonly agentWallet: AgentWalletQuoteGateway;
  private readonly clock: Clock;
  private readonly slippagePercent: string;
  private readonly maxSlippagePercent: string;
  private readonly abortSignal: AbortSignal | undefined;
  private readonly quoteStrategy: AgentWalletQuoteStrategy;
  private readonly nativeBalancesByChain: ReadonlyMap<number, NativeBalance>;

  constructor(
    agentWallet: AgentWalletQuoteGateway,
    clock?: Clock,
    slippagePercent?: string,
    maxSlippagePercent?: string,
    abortSignal?: AbortSignal,
    quoteStrategy?: AgentWalletQuoteStrategy,
    nativeBalances?: readonly NativeBalance[],
  );
  constructor(
    agentWallet: AgentWalletQuoteGateway,
    clock: Clock | undefined = Date.now,
    slippagePercent = DEFAULT_SLIPPAGE_PERCENT,
    maxSlippagePercent = DEFAULT_MAX_SLIPPAGE_PERCENT,
    abortSignal?: AbortSignal,
    quoteStrategy: AgentWalletQuoteStrategy = [],
    nativeBalances: readonly NativeBalance[] = [],
  ) {
    this.agentWallet = agentWallet;
    this.clock = clock ?? Date.now;
    this.slippagePercent = slippagePercent;
    this.maxSlippagePercent = maxSlippagePercent;
    this.abortSignal = abortSignal;
    this.quoteStrategy = [...quoteStrategy];
    this.nativeBalancesByChain = new Map(nativeBalances.map((balance) => [balance.chainId, balance]));
  }

  async quote(balance: DustBalance, policy: SweepPolicy): Promise<NormalizedQuote> {
    if (policy.sweepMode === "per-chain-native") {
      throw new SweepDustError("single-destination policy is required for destination quotes", "INVARIANT_FAILED", {
        sweepMode: policy.sweepMode,
      });
    }
    return this.quoteBalanceRoute(balance, {
      toSymbol: policy.destinationSymbol,
      toChainId: policy.destinationChainId,
      buyToken: policy.destinationAsset,
    });
  }

  async quoteToSourceNative(balance: DustBalance, sourceNativeSymbol: string): Promise<NormalizedQuote> {
    return this.quoteBalanceRoute(balance, {
      toSymbol: sourceNativeSymbol,
      toChainId: balance.chainId,
      buyToken: "native",
    });
  }

  private async quoteBalanceRoute(
    balance: DustBalance,
    route: { toSymbol: string; toChainId: number; buyToken: HexAddress | "native" },
  ): Promise<NormalizedQuote> {
    const fromAssetId = caip19AssetId(balance.chainId, balance.token);
    const toAssetId = caip19AssetId(route.toChainId, route.buyToken);
    const { quote, slippagePercent } = await this.quoteSwapWithSlippageLadder({
      fromSymbol: balance.symbol,
      toSymbol: route.toSymbol,
      fromAssetId,
      toAssetId,
      sourceUsdValue: balance.usdValue,
      amount: balance.humanAmount,
      fromChainId: balance.chainId,
      toChainId: route.toChainId,
    });
    assertAgentWalletQuoteRoute(quote, {
      fromSymbol: balance.symbol,
      toSymbol: route.toSymbol,
      amount: balance.humanAmount,
      fromChainId: balance.chainId,
      toChainId: route.toChainId,
      fromAssetId,
      toAssetId,
      allowFromSymbolAlias: isErc20AssetId(fromAssetId),
      allowToSymbolAlias: isErc20AssetId(toAssetId),
    });
    assertNoCriticalAgentWalletSecurityWarning(quote.raw);
    const rawAmounts = parseRawQuoteAmounts(quote.raw);
    assertTypedQuoteEconomicsMatchRaw(quote, rawAmounts);
    const gasEconomics = this.priceNativeNetworkFee(boundGasEconomics(quote, {
      fromSymbol: balance.symbol,
      toSymbol: route.toSymbol,
      ...(quote.fromAssetId ? { fromAssetId: quote.fromAssetId } : {}),
      ...(quote.toAssetId ? { toAssetId: quote.toAssetId } : {}),
      sourceUsdValue: balance.usdValue,
      amount: balance.humanAmount,
      fromChainId: balance.chainId,
      toChainId: route.toChainId,
      slippagePercent,
      quoteStrategy: [...this.quoteStrategy],
    }), balance.chainId, route.toChainId === balance.chainId && route.buyToken === "native"
      ? {
        destinationAmountRaw: rawAmounts.destAssetAmountRaw.toString(),
        nativeSymbol: route.toSymbol,
        sourceUsdValue: balance.usdValue,
      }
      : undefined);
    const estimatedFeesUsd = estimatedFeesWithPricedNetworkFee(
      safeEstimatedFeesUsd(quote.estimatedFeesUsd, rawAmounts.estimatedFeesUsd),
      gasEconomics,
    );
    const requiresApproval = booleanField(quote.raw, "requiresApproval");
    const buyDecimals = extractQuoteBuyDecimals(quote);

    return {
      provider: "metamask-agent-wallet",
      chainId: balance.chainId,
      sellToken: balance.token,
      sellSymbol: balance.symbol,
      buyToken: route.buyToken,
      buySymbol: route.toSymbol,
      ...(buyDecimals !== undefined ? { buyDecimals } : {}),
      sellAmountRaw: balance.balanceRaw,
      sellAmountHuman: balance.humanAmount,
      minBuyAmountRaw: rawAmounts.minDestAssetAmountRaw,
      ...(quote.sourceUsdValue ? { sourceUsdValue: quote.sourceUsdValue } : {}),
      estimatedFeesUsd,
      valueRaw: rawAmounts.destAssetAmountRaw,
      estimatedGasRaw: 0n,
      expiresAtUnixSeconds: quoteFreshnessDeadline(quote.providerExpiresAtUnixSeconds, this.clock()),
      agentWalletQuoteId: quote.quoteId,
      slippagePercent,
      quoteStrategy: [...this.quoteStrategy],
      ...(quote.selection ? { selection: cloneQuoteSelection(quote.selection) } : {}),
      ...(gasEconomics ? { gasEconomics } : {}),
      ...(requiresApproval === undefined ? {} : { requiresApproval }),
      raw: quote.raw,
    };
  }

  async quoteNativeGasTopUp(input: {
    fromChainId: number;
    toChainId: number;
    fromSymbol: string;
    toSymbol: string;
    amountHuman: string;
    sourceUsdValue?: string;
    userAccount: HexAddress;
    recipient: HexAddress;
  }): Promise<NormalizedQuote> {
    const sellAmountRaw = decimalToRawAmount(input.amountHuman, 18);
    const fromAssetId = caip19AssetId(input.fromChainId, "native");
    const toAssetId = caip19AssetId(input.toChainId, "native");
    const { quote, slippagePercent } = await this.quoteSwapWithSlippageLadder({
      fromSymbol: input.fromSymbol,
      toSymbol: input.toSymbol,
      fromAssetId,
      toAssetId,
      ...(input.sourceUsdValue ? { sourceUsdValue: input.sourceUsdValue } : {}),
      amount: input.amountHuman,
      fromChainId: input.fromChainId,
      toChainId: input.toChainId,
    });
    assertAgentWalletQuoteRoute(quote, {
      fromSymbol: input.fromSymbol,
      toSymbol: input.toSymbol,
      amount: input.amountHuman,
      fromChainId: input.fromChainId,
      toChainId: input.toChainId,
    });
    assertNoCriticalAgentWalletSecurityWarning(quote.raw);
    const rawAmounts = parseRawQuoteAmounts(quote.raw);
    assertTypedQuoteEconomicsMatchRaw(quote, rawAmounts);
    const gasEconomics = this.priceNativeNetworkFee(boundGasEconomics(quote, {
      fromSymbol: input.fromSymbol,
      toSymbol: input.toSymbol,
      ...(quote.fromAssetId ? { fromAssetId: quote.fromAssetId } : {}),
      ...(quote.toAssetId ? { toAssetId: quote.toAssetId } : {}),
      amount: input.amountHuman,
      fromChainId: input.fromChainId,
      toChainId: input.toChainId,
      slippagePercent,
      quoteStrategy: [...this.quoteStrategy],
    }), input.fromChainId, input.sourceUsdValue
      ? {
        destinationAmountRaw: sellAmountRaw.toString(),
        nativeSymbol: input.fromSymbol,
        sourceUsdValue: input.sourceUsdValue,
      }
      : undefined);
    const estimatedFeesUsd = estimatedFeesWithPricedNetworkFee(
      safeEstimatedFeesUsd(quote.estimatedFeesUsd, rawAmounts.estimatedFeesUsd),
      gasEconomics,
    );

    return {
      provider: "metamask-agent-wallet",
      chainId: input.fromChainId,
      sellToken: "native",
      sellSymbol: input.fromSymbol,
      buyToken: "native",
      buySymbol: input.toSymbol,
      sellAmountRaw,
      sellAmountHuman: input.amountHuman,
      minBuyAmountRaw: rawAmounts.minDestAssetAmountRaw,
      ...(quote.sourceUsdValue ? { sourceUsdValue: quote.sourceUsdValue } : {}),
      estimatedFeesUsd,
      valueRaw: rawAmounts.destAssetAmountRaw,
      estimatedGasRaw: 0n,
      expiresAtUnixSeconds: quoteFreshnessDeadline(quote.providerExpiresAtUnixSeconds, this.clock()),
      agentWalletQuoteId: quote.quoteId,
      slippagePercent,
      quoteStrategy: [...this.quoteStrategy],
      ...(quote.selection ? { selection: cloneQuoteSelection(quote.selection) } : {}),
      ...(gasEconomics ? { gasEconomics } : {}),
      raw: quote.raw,
    };
  }

  private priceNativeNetworkFee(
    gasEconomics: AgentWalletGasEconomics | undefined,
    sourceChainId: number,
    impliedNativeOutput?: {
      destinationAmountRaw: string;
      nativeSymbol: string;
      sourceUsdValue: string;
    },
  ): AgentWalletGasEconomics | undefined {
    if (!gasEconomics || gasEconomics.feeUsdCoverage === "complete") {
      return gasEconomics;
    }
    const networkFee = gasEconomics.networkFee;
    const nativeBalance = this.nativeBalancesByChain.get(sourceChainId);
    if (!networkFee) {
      throw unpricedNativeNetworkFee();
    }
    const usd = nativeBalance && areNativeTokenSymbolsEquivalentForChain(
      sourceChainId,
      nativeBalance.symbol,
      networkFee.symbol,
    )
      ? estimateNativeNetworkFeeUsd(nativeBalance, networkFee.amount)
      : estimateNativeNetworkFeeUsdFromImpliedNativeOutput(sourceChainId, networkFee, impliedNativeOutput);
    if (usd === undefined) {
      throw unpricedNativeNetworkFee();
    }
    return {
      ...gasEconomics,
      feeUsdCoverage: "complete",
      networkFee: {
        ...networkFee,
        usd,
      },
    };
  }

  private async quoteSwapWithSlippageLadder(input: {
    fromSymbol: string;
    toSymbol: string;
    fromAssetId: string;
    toAssetId: string;
    sourceUsdValue?: string;
    amount: string;
    fromChainId: number;
    toChainId: number;
  }): Promise<{ quote: Awaited<ReturnType<AgentWalletQuoteGateway["quoteSwap"]>>; slippagePercent: string }> {
    let lastError: unknown;
    for (const slippagePercent of this.slippageLadder()) {
      assertQuoteNotCancelled(this.abortSignal);
      try {
        return {
          quote: await this.agentWallet.quoteSwap({
            ...input,
            slippagePercent,
            ...(this.quoteStrategy.length > 0 ? { quoteStrategy: [...this.quoteStrategy] } : {}),
          }, this.abortSignal ? { signal: this.abortSignal } : undefined),
          slippagePercent,
        };
      } catch (error) {
        if (this.abortSignal?.aborted) {
          throw previewQuoteCancelledError();
        }
        const failureCode = classifyAgentWalletQuoteFailure(error);
        if (
          failureCode !== "agent_wallet_liquidity_unavailable" &&
          failureCode !== "agent_wallet_quote_destination_amount_validation_failed"
        ) {
          throw error;
        }
        lastError = error;
      }
    }
    throw lastError;
  }

  private slippageLadder(): string[] {
    const maxSlippagePercent = this.maxReviewedSlippagePercent();
    const initial = Number(this.slippagePercent);
    const maximum = Number(maxSlippagePercent);
    return [this.slippagePercent, "1", "2", maxSlippagePercent]
      .filter((candidate, index, candidates) => candidates.indexOf(candidate) === index)
      .filter((candidate, index) => index === 0 || (Number(candidate) > initial && Number(candidate) <= maximum))
      .slice(0, 4);
  }

  private maxReviewedSlippagePercent(): string {
    return Number(this.maxSlippagePercent) > Number(this.slippagePercent)
      ? this.maxSlippagePercent
      : this.slippagePercent;
  }
}

function localQuoteFreshnessDeadline(nowMilliseconds: number): number {
  return Math.floor(nowMilliseconds / 1_000) + localAgentWalletQuoteFreshnessSeconds;
}

function quoteFreshnessDeadline(
  providerExpiresAtUnixSeconds: number | undefined,
  nowMilliseconds: number,
): number {
  if (providerExpiresAtUnixSeconds === undefined) {
    return localQuoteFreshnessDeadline(nowMilliseconds);
  }
  const nowUnixSeconds = Math.floor(nowMilliseconds / 1_000);
  if (providerExpiresAtUnixSeconds - nowUnixSeconds < minimumProviderQuoteReviewWindowSeconds) {
    throw new SweepDustError(
      "MetaMask Agent Wallet quote expired or cannot provide the minimum review window",
      "AGENT_WALLET_PARSE_FAILED",
      {
        field: "providerQuoteExpiry",
        reason: "insufficient_review_window",
        recoveryAction: "retry_fresh_preview",
        minimumReviewWindowSeconds: minimumProviderQuoteReviewWindowSeconds,
      },
    );
  }
  return providerExpiresAtUnixSeconds;
}

function caip19AssetId(chainId: number, token: HexAddress | "native"): string {
  return token === "native"
    ? `eip155:${chainId}/slip44:${nativeSlip44(chainId)}`
    : `eip155:${chainId}/erc20:${token.toLowerCase()}`;
}

function nativeSlip44(chainId: number): string {
  const chain = supportedChainById(chainId);
  if (!chain) {
    throw new SweepDustError("Native asset chain is not supported", "INVARIANT_FAILED", { chainId });
  }
  return chain.nativeTokenSlip44;
}

function assertQuoteNotCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw previewQuoteCancelledError();
  }
}

function previewQuoteCancelledError(): SweepDustError {
  return new SweepDustError("Preview was cancelled", "INVARIANT_FAILED", { stage: "preview_cancelled" });
}

function parseRawQuoteAmounts(raw: string): {
  destAssetAmountRaw: bigint;
  minDestAssetAmountRaw: bigint;
  estimatedFeesUsd?: string;
} {
  const jsonAmounts = parseJsonQuoteAmounts(raw);
  if (jsonAmounts) {
    return jsonAmounts;
  }
  const destAssetAmountRaw = requiredUniqueBigintField(raw, "destAssetAmount");
  const minDestAssetAmountRaw = requiredUniqueBigintField(raw, "minDestAssetAmount");
  if (destAssetAmountRaw <= 0n || minDestAssetAmountRaw <= 0n) {
    throw rawQuoteParseError("MetaMask Agent Wallet quote output amounts must be positive", "destinationAmount");
  }
  if (minDestAssetAmountRaw > destAssetAmountRaw) {
    throw rawQuoteParseError("MetaMask Agent Wallet quote minimum output exceeds expected output", "minDestAssetAmount");
  }
  const estimatedFeesUsd = feeDataUsdTotal(raw);

  return {
    destAssetAmountRaw,
    minDestAssetAmountRaw,
    ...(estimatedFeesUsd === undefined ? {} : { estimatedFeesUsd }),
  };
}

function parseJsonQuoteAmounts(raw: string): {
  destAssetAmountRaw: bigint;
  minDestAssetAmountRaw: bigint;
  estimatedFeesUsd?: string;
} | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) {
    throw rawQuoteParseError("MetaMask Agent Wallet JSON quote output is invalid", "output");
  }
  const destination = parseUint256DecimalString(jsonStringField(parsed, "destAssetAmount"));
  const minimum = parseUint256DecimalString(jsonStringField(parsed, "minDestAssetAmount"));
  if (destination === undefined || minimum === undefined || destination <= 0n || minimum <= 0n) {
    throw rawQuoteParseError("MetaMask Agent Wallet quote output amounts must be positive", "destinationAmount");
  }
  if (minimum > destination) {
    throw rawQuoteParseError("MetaMask Agent Wallet quote minimum output exceeds expected output", "minDestAssetAmount");
  }
  const feeData = parsed["feeData"];
  if (!isRecord(feeData) || Object.keys(feeData).length === 0) {
    throw rawQuoteParseError("MetaMask Agent Wallet quote output did not include estimated fees", "estimatedFeesUsd");
  }
  let estimatedFeesUsd = "0";
  for (const entry of Object.values(feeData)) {
    if (!isRecord(entry)) {
      throw rawQuoteParseError("MetaMask Agent Wallet quote output included invalid fee data", "estimatedFeesUsd");
    }
    const usd = entry["usd"];
    if (typeof usd !== "string" || !isBoundedUnsignedDecimalString(usd)) {
      throw rawQuoteParseError("MetaMask Agent Wallet quote output included invalid fee USD", "estimatedFeesUsd");
    }
    estimatedFeesUsd = addDecimalStrings(estimatedFeesUsd, usd);
  }
  return {
    destAssetAmountRaw: destination,
    minDestAssetAmountRaw: minimum,
    estimatedFeesUsd,
  };
}

function assertTypedQuoteEconomicsMatchRaw(
  quote: { destAssetAmountRaw?: string; minDestAssetAmountRaw?: string },
  rawAmounts: { destAssetAmountRaw: bigint; minDestAssetAmountRaw: bigint },
): void {
  if (quote.destAssetAmountRaw === undefined && quote.minDestAssetAmountRaw === undefined) {
    return;
  }
  const typedDestination = parseUint256DecimalString(quote.destAssetAmountRaw);
  const typedMinimum = parseUint256DecimalString(quote.minDestAssetAmountRaw);
  if (
    typedDestination === undefined
    || typedMinimum === undefined
    || typedDestination !== rawAmounts.destAssetAmountRaw
    || typedMinimum !== rawAmounts.minDestAssetAmountRaw
  ) {
    throw new SweepDustError(
      "Agent Wallet typed quote economics do not match the executable quote payload",
      "AGENT_WALLET_PARSE_FAILED",
      { field: "quoteEconomicsBinding" },
    );
  }
}

function assertAgentWalletQuoteRoute(
  quote: {
    fromSymbol: string;
    toSymbol: string;
    fromAssetId?: string;
    toAssetId?: string;
    amount: string;
    fromChainId: number;
    toChainId: number;
  },
  expected: {
    fromSymbol: string;
    toSymbol: string;
    fromAssetId?: string;
    toAssetId?: string;
    amount: string;
    fromChainId: number;
    toChainId: number;
    allowFromSymbolAlias?: boolean;
    allowToSymbolAlias?: boolean;
  },
): void {
  const fromSymbolMatches = quote.fromSymbol === expected.fromSymbol || expected.allowFromSymbolAlias === true;
  const toSymbolMatches = quote.toSymbol === expected.toSymbol || expected.allowToSymbolAlias === true;
  const fromAssetMatches =
    !quote.fromAssetId ||
    !expected.fromAssetId ||
    quote.fromAssetId.toLowerCase() === expected.fromAssetId.toLowerCase();
  const toAssetMatches =
    !quote.toAssetId ||
    !expected.toAssetId ||
    quote.toAssetId.toLowerCase() === expected.toAssetId.toLowerCase();
  if (
    !fromSymbolMatches ||
    !toSymbolMatches ||
    !fromAssetMatches ||
    !toAssetMatches ||
    quote.amount !== expected.amount ||
    quote.fromChainId !== expected.fromChainId ||
    quote.toChainId !== expected.toChainId
  ) {
    throw rawQuoteParseError("MetaMask Agent Wallet quote route did not match the requested route", "route");
  }
}

function extractQuoteBuyDecimals(quote: { buyDecimals?: number; raw: string }): number | undefined {
  if (quote.buyDecimals !== undefined) {
    if (!Number.isSafeInteger(quote.buyDecimals) || quote.buyDecimals < 0 || quote.buyDecimals > 36) {
      throw rawQuoteParseError("MetaMask Agent Wallet quote output included invalid destAsset.decimals", "destAsset.decimals");
    }
    return quote.buyDecimals;
  }
  try {
    const parsed = JSON.parse(quote.raw) as unknown;
    if (isRecord(parsed)) {
      const candidate = isRecord(parsed["selectedQuote"]) ? parsed["selectedQuote"] : parsed;
      const destAsset = isRecord(candidate["destAsset"]) ? candidate["destAsset"] : undefined;
      const decimals = destAsset?.["decimals"];
      if (decimals !== undefined) {
        if (typeof decimals !== "number" || !Number.isSafeInteger(decimals) || decimals < 0 || decimals > 36) {
          throw rawQuoteParseError("MetaMask Agent Wallet quote output included invalid destAsset.decimals", "destAsset.decimals");
        }
        return decimals;
      }
    }
  } catch (error) {
    if (error instanceof SweepDustError) {
      throw error;
    }
  }
  return undefined;
}

function isErc20AssetId(value: string): boolean {
  return /^eip155:\d+\/erc20:0x[0-9a-f]{40}$/iu.test(value);
}

function requiredUniqueBigintField(raw: string, field: string): bigint {
  const values = toonFieldValues(raw, field);
  if (values.length !== 1) {
    throw rawQuoteParseError(`MetaMask Agent Wallet quote output must include one ${field}`, field);
  }
  const match = /^"?(\d+)"?$/u.exec(values[0]!);
  const amount = match?.[1] ? parseUint256DecimalString(match[1]) : undefined;
  if (amount === undefined) {
    throw rawQuoteParseError(`MetaMask Agent Wallet quote output included an invalid ${field}`, field);
  }
  return amount;
}

function feeDataUsdTotal(raw: string): string | undefined {
  const feeDataLines = raw.split(/\r?\n/u).filter((line) => line.trim() === "feeData:");
  if (feeDataLines.length > 1) {
    throw rawQuoteParseError("MetaMask Agent Wallet quote output included duplicate feeData blocks", "estimatedFeesUsd");
  }
  let feeDataIndent: number | undefined;
  let total: string | undefined;
  for (const line of raw.split(/\r?\n/u)) {
    const trimmed = line.trim();
    const indent = line.length - line.trimStart().length;
    if (feeDataIndent === undefined) {
      if (trimmed === "feeData:") {
        feeDataIndent = indent;
      }
      continue;
    }
    if (trimmed && indent <= feeDataIndent) {
      break;
    }
    if (!trimmed.startsWith("usd:")) {
      continue;
    }
    const value = quotedOrPlainUnsignedDecimal(trimmed.slice("usd:".length).trim());
    if (value === undefined) {
      throw rawQuoteParseError("MetaMask Agent Wallet quote output included invalid fee USD", "estimatedFeesUsd");
    }
    total = addDecimalStrings(total ?? "0", value);
  }
  return total;
}

function quotedOrPlainUnsignedDecimal(value: string): string | undefined {
  const startsQuoted = value.startsWith('"');
  const endsQuoted = value.endsWith('"');
  if (startsQuoted !== endsQuoted) {
    return undefined;
  }
  const decimal = startsQuoted ? value.slice(1, -1) : value;
  return isBoundedUnsignedDecimalString(decimal) ? decimal : undefined;
}

function assertNoCriticalAgentWalletSecurityWarning(raw: string): void {
  if (jsonHasCriticalAgentWalletSecurityWarning(raw) || textHasCriticalAgentWalletSecurityWarning(raw)) {
    throw rawQuoteParseError(
      "MetaMask Agent Wallet quote returned a critical security warning",
      "securityWarning",
    );
  }
}

function jsonHasCriticalAgentWalletSecurityWarning(raw: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return false;
  }
  const stack: Array<{ value: unknown; depth: number; securityContext: boolean }> = [{
    value: parsed,
    depth: 0,
    securityContext: false,
  }];
  const maxVisitedSecurityValues = 2_048;
  const maxSecurityValueDepth = 12;
  let visited = 0;
  while (stack.length > 0 && visited < maxVisitedSecurityValues) {
    const current = stack.pop()!;
    visited += 1;
    if (current.depth > maxSecurityValueDepth) {
      return true;
    }
    if (typeof current.value === "string") {
      if (current.securityContext && criticalAgentWalletWarningTerm(current.value)) {
        return true;
      }
      continue;
    }
    if (Array.isArray(current.value)) {
      for (const item of current.value) {
        stack.push({
          value: item,
          depth: current.depth + 1,
          securityContext: current.securityContext,
        });
      }
      continue;
    }
    if (!isRecord(current.value)) {
      continue;
    }
    for (const [key, value] of Object.entries(current.value)) {
      const nextSecurityContext = current.securityContext || agentWalletSecurityContextKey(key);
      if (
        nextSecurityContext
        && agentWalletSecurityValueKey(key)
        && typeof value === "string"
        && criticalAgentWalletWarningTerm(value)
      ) {
        return true;
      }
      if (nextSecurityContext && typeof value === "boolean" && criticalAgentWalletBooleanSignal(key, value)) {
        return true;
      }
      stack.push({
        value,
        depth: current.depth + 1,
        securityContext: nextSecurityContext,
      });
    }
  }
  return stack.length > 0;
}

function textHasCriticalAgentWalletSecurityWarning(raw: string): boolean {
  for (const line of raw.split(/\r?\n/u)) {
    const normalized = line.trim().toLowerCase();
    if (!normalized || !agentWalletSecurityContextText(normalized)) {
      continue;
    }
    if (nonCriticalAgentWalletWarningText(normalized)) {
      continue;
    }
    if (criticalAgentWalletWarningTerm(normalized)) {
      return true;
    }
  }
  return false;
}

function agentWalletSecurityContextKey(key: string): boolean {
  return /security|threat|warning|simulation|guard|risk/u.test(key.toLowerCase());
}

function agentWalletSecurityValueKey(key: string): boolean {
  return /severity|status|result|action|verdict|level|code|reason|message/u.test(key.toLowerCase());
}

function agentWalletSecurityContextText(text: string): boolean {
  return /security|threat|warning|simulation|guard|risk/u.test(text);
}

function nonCriticalAgentWalletWarningText(text: string): boolean {
  return /no critical|no security warning|warnings:\s*\[\]|warning:\s*none|severity:\s*none/u.test(text);
}

function criticalAgentWalletWarningTerm(value: string): boolean {
  return /critical|severe|blocked|rejected|unsafe|malicious|honeypot|drain|blacklist|frozen|paused|simulation[_ -]?failed|failed/u
    .test(value.toLowerCase());
}

function criticalAgentWalletBooleanSignal(key: string, value: boolean): boolean {
  const normalized = key.toLowerCase();
  if (value) {
    return /critical|severe|blocked|rejected|unsafe|malicious|honeypot|drain|blacklist|frozen|paused|failed/u
      .test(normalized);
  }
  return /safe|success|passed|valid|allowed|approved/u.test(normalized);
}

function booleanField(raw: string, field: string): boolean | undefined {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (isRecord(parsed)) {
      const value = parsed[field];
      if (value === undefined) {
        return undefined;
      }
      if (typeof value !== "boolean") {
        throw rawQuoteParseError(`MetaMask Agent Wallet quote output included invalid ${field}`, field);
      }
      return value;
    }
  } catch (error) {
    if (error instanceof SweepDustError) {
      throw error;
    }
  }
  const values = toonFieldValues(raw, field);
  if (values.length === 0) {
    return undefined;
  }
  if (values.length !== 1 || (values[0] !== "true" && values[0] !== "false")) {
    throw rawQuoteParseError(`MetaMask Agent Wallet quote output included invalid ${field}`, field);
  }
  return values[0] === "true";
}

function jsonStringField(record: Record<string, unknown>, field: string): string {
  const value = record[field];
  if (typeof value !== "string") {
    throw rawQuoteParseError(`MetaMask Agent Wallet quote output included invalid ${field}`, field);
  }
  return value;
}

function cloneQuoteSelection(
  selection: NonNullable<NormalizedQuote["selection"]>,
): NonNullable<NormalizedQuote["selection"]> {
  return {
    ...selection,
    appliedStrategy: [...selection.appliedStrategy],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decimalToRawAmount(amount: string, decimals: number): bigint {
  const raw = decimalToRawAmountExact(amount, decimals);
  if (raw === undefined) {
    throw rawQuoteParseError("Invalid native gas top-up amount", "amountHuman");
  }
  return raw;
}

function safeEstimatedFeesUsd(provided: string | undefined, fallback: string | undefined): string {
  if (provided !== undefined && !isBoundedUnsignedDecimalString(provided)) {
    throw rawQuoteParseError("MetaMask Agent Wallet quote output included invalid estimated fees", "estimatedFeesUsd");
  }
  if (fallback !== undefined && !isBoundedUnsignedDecimalString(fallback)) {
    throw rawQuoteParseError("MetaMask Agent Wallet quote output included invalid estimated fees", "estimatedFeesUsd");
  }
  if (provided === undefined && fallback === undefined) {
    throw rawQuoteParseError("MetaMask Agent Wallet quote output did not include estimated fees", "estimatedFeesUsd");
  }
  if (provided === undefined) {
    return fallback!;
  }
  if (fallback === undefined) {
    return provided;
  }
  return compareDecimalStrings(provided, fallback) >= 0 ? provided : fallback;
}

function boundGasEconomics(
  quote: Awaited<ReturnType<AgentWalletQuoteGateway["quoteSwap"]>>,
  input: Parameters<AgentWalletQuoteGateway["quoteSwap"]>[0],
): AgentWalletGasEconomics | undefined {
  if (!quote.selection) {
    if (quote.gasEconomics !== undefined) {
      throw rawQuoteParseError(
        "MetaMask Agent Wallet gas economics require an all-quotes selection binding",
        "quoteGasEconomicsBinding",
      );
    }
    return undefined;
  }
  if (!quote.gasEconomics) {
    throw rawQuoteParseError(
      "MetaMask Agent Wallet all-quotes output omitted gas economics",
      "quoteGasEconomicsBinding",
    );
  }
  const parsed = parseAgentWalletSelectedQuoteEconomics(quote.raw, input);
  if (
    !isDeepStrictEqual(parsed.gasEconomics, quote.gasEconomics)
    || parsed.destAssetAmountRaw !== quote.destAssetAmountRaw
    || parsed.minDestAssetAmountRaw !== quote.minDestAssetAmountRaw
    || parsed.estimatedFeesUsd !== quote.estimatedFeesUsd
  ) {
    throw rawQuoteParseError(
      "MetaMask Agent Wallet typed gas economics drifted from the selected quote",
      "quoteGasEconomicsBinding",
    );
  }
  return cloneGasEconomics(parsed.gasEconomics);
}

function cloneGasEconomics(value: AgentWalletGasEconomics): AgentWalletGasEconomics {
  return {
    ...value,
    ...(value.networkFee ? { networkFee: { ...value.networkFee } } : {}),
    ...(value.serviceFeeToken ? { serviceFeeToken: { ...value.serviceFeeToken } } : {}),
    ...(value.feeToken ? { feeToken: { ...value.feeToken } } : {}),
  };
}

function estimatedFeesWithPricedNetworkFee(
  routeFeesUsd: string,
  gasEconomics: AgentWalletGasEconomics | undefined,
): string {
  const networkFeeUsd = gasEconomics?.networkFee?.usd;
  return networkFeeUsd === undefined
    ? routeFeesUsd
    : addDecimalStrings(routeFeesUsd, networkFeeUsd);
}

export function estimateNativeNetworkFeeUsd(
  balance: Pick<NativeBalance, "amount" | "usdValue" | "nativePriceUsd">,
  networkFeeAmount: string,
): string | undefined {
  if (balance.nativePriceUsd && isBoundedUnsignedDecimalString(balance.nativePriceUsd)) {
    return multiplyDecimalStringsBounded(networkFeeAmount, balance.nativePriceUsd);
  }
  const amount = decimalFraction(balance.amount);
  const usdValue = decimalFraction(balance.usdValue);
  const networkFee = decimalFraction(networkFeeAmount);
  if (
    !amount
    || !usdValue
    || !networkFee
    || amount.units <= 0n
    || (networkFee.units > 0n && usdValue.units <= 0n)
  ) {
    return undefined;
  }
  if (networkFee.units === 0n) {
    return "0";
  }
  const outputDecimals = 18;
  const numerator = usdValue.units
    * networkFee.units
    * (10n ** BigInt(amount.scale + outputDecimals));
  const denominator = amount.units
    * (10n ** BigInt(usdValue.scale + networkFee.scale));
  const roundedUp = (numerator + denominator - 1n) / denominator;
  return formatFixedDecimal(roundedUp, outputDecimals);
}

function estimateNativeNetworkFeeUsdFromImpliedNativeOutput(
  sourceChainId: number,
  networkFee: NonNullable<AgentWalletGasEconomics["networkFee"]>,
  impliedNativeOutput:
    | { destinationAmountRaw: string; nativeSymbol: string; sourceUsdValue: string }
    | undefined,
): string | undefined {
  if (
    !impliedNativeOutput ||
    !areNativeTokenSymbolsEquivalentForChain(sourceChainId, networkFee.symbol, impliedNativeOutput.nativeSymbol)
  ) {
    return undefined;
  }
  const destinationAmountRaw = parseUint256DecimalString(impliedNativeOutput.destinationAmountRaw);
  if (destinationAmountRaw === undefined || destinationAmountRaw <= 0n) {
    return undefined;
  }
  return estimateNativeNetworkFeeUsd({
    amount: formatFixedDecimal(destinationAmountRaw, 18),
    usdValue: impliedNativeOutput.sourceUsdValue,
  }, networkFee.amount);
}

function multiplyDecimalStringsBounded(left: string, right: string): string | undefined {
  const leftFraction = decimalFraction(left);
  const rightFraction = decimalFraction(right);
  if (!leftFraction || !rightFraction) {
    return undefined;
  }
  const outputDecimals = 18;
  const scaled = leftFraction.units * rightFraction.units * (10n ** BigInt(outputDecimals));
  const denominator = 10n ** BigInt(leftFraction.scale + rightFraction.scale);
  const roundedUp = (scaled + denominator - 1n) / denominator;
  return formatFixedDecimal(roundedUp, outputDecimals);
}

function decimalFraction(value: string): { units: bigint; scale: number } | undefined {
  if (!isBoundedUnsignedDecimalString(value)) {
    return undefined;
  }
  const [integer = "0", fraction = ""] = value.split(".", 2);
  return {
    units: BigInt(`${integer}${fraction}`),
    scale: fraction.length,
  };
}

function formatFixedDecimal(value: bigint, decimals: number): string {
  const padded = value.toString().padStart(decimals + 1, "0");
  const integer = padded.slice(0, -decimals);
  const fraction = padded.slice(-decimals).replace(/0+$/u, "");
  return fraction.length === 0 ? integer : `${integer}.${fraction}`;
}

function unpricedNativeNetworkFee(): SweepDustError {
  return new SweepDustError(
    "MetaMask Agent Wallet native network fee lacks bounded USD price evidence",
    "AGENT_WALLET_PARSE_FAILED",
    { field: "networkFee.usd" },
  );
}

function toonFieldValues(raw: string, field: string): string[] {
  const values: string[] = [];
  for (const line of raw.split(/\r?\n/u)) {
    const separator = line.indexOf(":");
    if (separator === -1 || line.slice(0, separator).trim() !== field) {
      continue;
    }
    values.push(line.slice(separator + 1).trim());
  }
  return values;
}

function rawQuoteParseError(message: string, field: string): SweepDustError {
  return new SweepDustError(message, "AGENT_WALLET_PARSE_FAILED", { field });
}
