import { createHash } from "node:crypto";

import {
  decimalToRawAmountExact,
  isBoundedUnsignedDecimalString,
  parseUint256DecimalString,
} from "../domain/decimal.js";
import { SweepDustError } from "../domain/errors.js";
import { areNativeTokenSymbolsEquivalentForChain } from "../config/chains.js";
import { minimumRawAmountForSlippage } from "../config/slippage.js";
import type {
  AgentWalletGasEconomics,
  AgentWalletQuoteSelection,
} from "../domain/types.js";
import { addDecimalStrings, compareDecimalStrings } from "../planner/profitability.js";
import type { QuoteSwapInput } from "./gateway.js";
import { assertSafeAgentWalletId } from "./idValidation.js";
import { isAgentWalletQuoteStrategy } from "./quoteStrategy.js";

const maxAllQuotesCandidates = 64;
const feeUsdKeys = [
  "usd",
  "usdValue",
  "usdAmount",
  "amountUsd",
  "amountUSD",
  "feeUsd",
  "feeUSD",
  "feeAmountUsd",
  "feeAmountUSD",
  "valueUsd",
  "estimatedUsd",
  "estimatedFeeUsd",
  "estimatedFeeUSD",
  "networkFeeUsd",
  "networkFeeUSD",
  "totalUsd",
  "totalUSD",
  "totalFeeUsd",
  "totalFeeUSD",
] as const;
const networkFeeValueKeys = [
  "amount",
  "value",
  "humanAmount",
  "formatted",
  "display",
  "formattedAmount",
  "amountFormatted",
  "displayValue",
] as const;
const networkFeeSymbolKeys = [
  "symbol",
  "unit",
  "currency",
  "ticker",
  "assetSymbol",
  "tokenSymbol",
  "nativeSymbol",
] as const;

type SafeValueShapeItemCount = "0" | "1-4" | "5-16" | ">16";
type SafeValueShapeStringLength = "0" | "1-32" | "33-128" | ">128";
type SafeValueShapeStringPattern =
  | "amount-unit"
  | "currency-prefixed"
  | "digits"
  | "numeric"
  | "other"
  | "unit-amount";
type SafeValueShapeStringUnitRelation =
  | "differs-symbol"
  | "matches-symbol"
  | "missing-symbol"
  | "no-unit";
type SafeValueShapeStringSourceUnitRelation =
  | "differs-source-symbol"
  | "matches-source-symbol"
  | "missing-source-symbol"
  | "no-unit";
type SafeValueShapeStringUnitCategory =
  | "expected-symbol"
  | "expected-symbol-chain-qualified"
  | "known-fiat"
  | "missing-symbol"
  | "no-unit"
  | "other"
  | "symbol"
  | "symbol-chain-qualified";

type SafeValueShape = {
  type: "array" | "boolean" | "null" | "number" | "object" | "string" | "undefined";
  keys?: string[];
  itemCount?: SafeValueShapeItemCount;
  stringLength?: SafeValueShapeStringLength;
  stringPattern?: SafeValueShapeStringPattern;
  stringUnitRelation?: SafeValueShapeStringUnitRelation;
  stringSourceUnitRelation?: SafeValueShapeStringSourceUnitRelation;
  feeUsdEvidence?: "positive" | "zero-or-missing";
  stringUnitCategory?: SafeValueShapeStringUnitCategory;
};

export interface ParsedAgentWalletAllQuotes {
  quoteId: string;
  destAssetAmountRaw: string;
  minDestAssetAmountRaw: string;
  buyDecimals?: number;
  sourceUsdValue?: string;
  estimatedFeesUsd: string;
  providerExpiresAtUnixSeconds?: number;
  gasEconomics: AgentWalletGasEconomics;
  selection: AgentWalletQuoteSelection;
  selectedRaw: string;
}

export type ParsedAgentWalletSelectedQuoteEconomics = Pick<
  ParsedAgentWalletAllQuotes,
  "destAssetAmountRaw" | "minDestAssetAmountRaw" | "sourceUsdValue" | "estimatedFeesUsd" | "gasEconomics"
>;

export function parseAgentWalletAllQuotesResponse(
  stdout: string,
  input: QuoteSwapInput,
): ParsedAgentWalletAllQuotes {
  const root = parseRoot(stdout);
  const data = requiredRecord(root["data"], "data");
  const selected = requiredRecord(data["quote"], "quote");
  const candidates = data["allQuotes"];
  if (!Array.isArray(candidates) || candidates.length === 0 || candidates.length > maxAllQuotesCandidates) {
    throw parseError("allQuotes");
  }
  if (!candidates.every(isRecord)) {
    throw parseError("allQuotes");
  }
  assertNoRawExecutionPayloadFields(data, "data");

  const selectedQuoteId = optionalQuoteHandle(selected, "quoteId");
  const topLevelQuoteId = optionalQuoteHandle(data, "quoteId");
  if (selectedQuoteId) {
    assertSafeAgentWalletId(selectedQuoteId, "quoteId");
  }
  if (topLevelQuoteId) {
    assertSafeAgentWalletId(topLevelQuoteId, "quoteId");
  }
  if (selectedQuoteId && topLevelQuoteId && selectedQuoteId !== topLevelQuoteId) {
    throw parseError("selectedQuote");
  }
  const requestedQuoteId = topLevelQuoteId ?? selectedQuoteId;

  const quoteIds = new Set<string>();
  const candidateQuoteIds: string[] = [];
  for (const [index, candidate] of candidates.entries()) {
    const candidateQuoteId = requiredQuoteHandle(candidate, "quoteId");
    assertSafeAgentWalletId(candidateQuoteId, "quoteId");
    if (quoteIds.has(candidateQuoteId)) {
      throw parseError("duplicateQuoteId");
    }
    quoteIds.add(candidateQuoteId);
    candidateQuoteIds[index] = candidateQuoteId;
  }
  const selectedIndex = selectedCandidateIndex({
    selected,
    candidates,
    candidateQuoteIds,
    ...(requestedQuoteId ? { requestedQuoteId } : {}),
  });
  if (selectedIndex < 0) {
    throw parseError("selectedQuote", selectedQuoteMatchDiagnosticShape({
      selected,
      candidates,
      ...(requestedQuoteId ? { requestedQuoteId } : {}),
    }));
  }
  const quoteId = candidateQuoteIds[selectedIndex]!;
  const selectedCandidate = candidates[selectedIndex]!;
  assertCandidateRoute(selectedCandidate, input);

  const appliedStrategy = data["strategy"];
  if (!isAgentWalletQuoteStrategy(appliedStrategy)) {
    throw parseError("strategy");
  }
  if (
    input.quoteStrategy
    && input.quoteStrategy.length > 0
    && !sameStrings(appliedStrategy, input.quoteStrategy)
  ) {
    throw parseError("strategy");
  }

  const economics = candidateEconomics(selectedCandidate, input);
  const providerExpiresAtUnixSeconds = providerQuoteExpiry([
    selectedCandidate,
    selected,
    data,
  ]);
  const selection: AgentWalletQuoteSelection = {
    mode: "all-quotes",
    candidateCount: candidates.length,
    selectedIndex,
    candidateSetHash: sha256(canonicalJson(candidates.map(withoutQuoteId))),
    selectedRouteHash: sha256(canonicalJson(withoutQuoteId(selectedCandidate))),
    appliedStrategy: [...appliedStrategy],
  };

  return {
    quoteId,
    destAssetAmountRaw: economics.destAssetAmountRaw,
    minDestAssetAmountRaw: economics.minDestAssetAmountRaw,
    ...(economics.buyDecimals === undefined ? {} : { buyDecimals: economics.buyDecimals }),
    ...(economics.sourceUsdValue ? { sourceUsdValue: economics.sourceUsdValue } : {}),
    estimatedFeesUsd: economics.estimatedFeesUsd,
    ...(providerExpiresAtUnixSeconds === undefined ? {} : { providerExpiresAtUnixSeconds }),
    gasEconomics: economics.gasEconomics,
    selection,
    selectedRaw: JSON.stringify(selectedCandidate),
  };
}

function providerQuoteExpiry(values: readonly Record<string, unknown>[]): number | undefined {
  const candidates = values.flatMap((value) => [
    value["expiresAtUnixSeconds"],
    value["validUntilUnixSeconds"],
    value["expiresAt"],
    value["validUntil"],
    value["expiry"],
  ]).filter((value) => value !== undefined);
  if (candidates.length === 0) {
    return undefined;
  }
  const expiries = candidates.map(parseProviderQuoteExpiry);
  if (expiries.some((expiry) => expiry !== expiries[0])) {
    throw parseError("providerQuoteExpiry");
  }
  return expiries[0];
}

function parseProviderQuoteExpiry(value: unknown): number {
  const milliseconds = typeof value === "string" && /[Tt]/u.test(value)
    ? Date.parse(value)
    : Number(value);
  if (!Number.isSafeInteger(milliseconds) || milliseconds <= 0) {
    throw parseError("providerQuoteExpiry");
  }
  const seconds = milliseconds >= 1_000_000_000_000
    ? Math.floor(milliseconds / 1_000)
    : milliseconds;
  if (seconds < 1_577_836_800 || seconds > 4_102_444_800) {
    throw parseError("providerQuoteExpiry");
  }
  return seconds;
}

function selectedCandidateIndex(input: {
  requestedQuoteId?: string;
  selected: Record<string, unknown>;
  candidates: Record<string, unknown>[];
  candidateQuoteIds: string[];
}): number {
  if (input.requestedQuoteId) {
    return input.candidateQuoteIds.indexOf(input.requestedQuoteId);
  }
  const selectedRouteHash = selectedComparableRouteHash(input.selected);
  if (!selectedRouteHash) {
    throw parseError("quoteId", input.selected);
  }
  const matches: number[] = [];
  for (const [index, candidate] of input.candidates.entries()) {
    if (selectedComparableRouteHash(candidate) === selectedRouteHash) {
      matches.push(index);
    }
  }
  return matches.length === 1 ? matches[0]! : -1;
}

function selectedComparableRouteHash(value: Record<string, unknown>): string | undefined {
  const destAssetAmount = optionalRawAmountField(value, "destAssetAmount", "destAssetAmountRaw");
  const minDestAssetAmount = optionalRawAmountField(value, "minDestAssetAmount", "minDestAssetAmountRaw");
  if (
    value["srcChainId"] === undefined ||
    value["destChainId"] === undefined ||
    value["srcAssetAmount"] === undefined ||
    destAssetAmount === undefined ||
    minDestAssetAmount === undefined ||
    value["srcAsset"] === undefined ||
    value["destAsset"] === undefined
  ) {
    return undefined;
  }
  return sha256(canonicalJson({
    ...withoutQuoteIdAndRawAmountAliases(value),
    destAssetAmount,
    minDestAssetAmount,
  }));
}

function requiredRawAmountField(
  value: Record<string, unknown>,
  canonicalField: string,
  aliasField: string,
): string {
  const amount = optionalRawAmountField(value, canonicalField, aliasField);
  if (amount === undefined) {
    throw parseError(canonicalField, {
      [canonicalField]: value[canonicalField],
      [aliasField]: value[aliasField],
    });
  }
  return amount;
}

function optionalRawAmountField(
  value: Record<string, unknown>,
  canonicalField: string,
  aliasField: string,
): string | undefined {
  const canonicalValue = optionalString(value[canonicalField], canonicalField);
  const aliasValue = optionalString(value[aliasField], aliasField);
  if (canonicalValue !== undefined && aliasValue !== undefined && canonicalValue !== aliasValue) {
    throw parseError(canonicalField, {
      [canonicalField]: canonicalValue,
      [aliasField]: aliasValue,
    });
  }
  return canonicalValue ?? aliasValue;
}

function selectedQuoteMatchDiagnosticShape(input: {
  requestedQuoteId?: string;
  selected: Record<string, unknown>;
  candidates: Record<string, unknown>[];
}): Record<string, true> {
  const selectedRouteHash = selectedComparableRouteHash(input.selected);
  if (!selectedRouteHash) {
    return {
      ...(input.requestedQuoteId ? { requestedQuoteIdPresent: true } : { requestedQuoteIdAbsent: true }),
      selectedRouteMissing: true,
    };
  }
  let matchCount = 0;
  for (const candidate of input.candidates) {
    if (selectedComparableRouteHash(candidate) === selectedRouteHash) {
      matchCount += 1;
    }
  }
  return {
    ...(input.requestedQuoteId ? { requestedQuoteIdPresent: true } : { requestedQuoteIdAbsent: true }),
    selectedRouteComparable: true,
    ...(matchCount === 0
      ? { candidateRouteMatchesZero: true }
      : matchCount === 1
        ? { candidateRouteMatchesOne: true }
        : { candidateRouteMatchesMultiple: true }),
  };
}

export function parseAgentWalletSelectedQuoteEconomics(
  selectedRaw: string,
  input: QuoteSwapInput,
): ParsedAgentWalletSelectedQuoteEconomics {
  let selected: Record<string, unknown>;
  try {
    selected = requiredRecord(JSON.parse(selectedRaw) as unknown, "quote");
  } catch (error) {
    if (error instanceof SweepDustError) {
      throw error;
    }
    throw parseError("quote");
  }
  assertCandidateRoute(selected, input);
  return candidateEconomics(selected, input);
}

function parseRoot(stdout: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(stdout) as unknown;
    const root = requiredRecord(parsed, "output");
    if (root["ok"] !== true) {
      throw parseError("ok");
    }
    return root;
  } catch (error) {
    if (error instanceof SweepDustError) {
      throw error;
    }
    throw parseError("output");
  }
}

function assertCandidateRoute(candidate: Record<string, unknown>, input: QuoteSwapInput): void {
  if (
    requiredSafeInteger(candidate["srcChainId"], "srcChainId") !== input.fromChainId
    || requiredSafeInteger(candidate["destChainId"], "destChainId") !== input.toChainId
  ) {
    throw parseError("route");
  }
  const srcAsset = requiredRecord(candidate["srcAsset"], "srcAsset");
  const destAsset = requiredRecord(candidate["destAsset"], "destAsset");
  if (
    (srcAsset["chainId"] !== undefined
      && requiredSafeInteger(srcAsset["chainId"], "srcAsset.chainId") !== input.fromChainId)
    || (destAsset["chainId"] !== undefined
      && requiredSafeInteger(destAsset["chainId"], "destAsset.chainId") !== input.toChainId)
  ) {
    throw parseError("route");
  }
  if (input.fromAssetId) {
    assertCandidateAssetIdentity(srcAsset, input.fromAssetId, "srcAsset");
  }
  if (input.toAssetId) {
    assertCandidateAssetIdentity(destAsset, input.toAssetId, "destAsset");
  }
  const sourceSymbolMatches = isErc20AssetId(input.fromAssetId) ||
    requiredString(srcAsset["symbol"], "srcAsset.symbol").toUpperCase() === input.fromSymbol.toUpperCase();
  const destinationSymbolMatches = isErc20AssetId(input.toAssetId) ||
    requiredString(destAsset["symbol"], "destAsset.symbol").toUpperCase() === input.toSymbol.toUpperCase();
  if (!sourceSymbolMatches || !destinationSymbolMatches) {
    throw parseError("route");
  }

  const srcDecimals = requiredSafeInteger(srcAsset["decimals"], "srcAsset.decimals");
  if (srcDecimals < 0 || srcDecimals > 36) {
    throw parseError("srcAsset.decimals");
  }
  const expectedSourceAmount = decimalToRawAmountExact(input.amount, srcDecimals);
  if (expectedSourceAmount === undefined) {
    throw parseError("srcAssetAmount");
  }

  const slippage = requiredSlippage(candidate["slippage"]);
  if (compareDecimalStrings(slippage, input.slippagePercent) !== 0) {
    throw parseError("slippage");
  }
  candidateEconomics(candidate, input, expectedSourceAmount);
}

function isErc20AssetId(value: string | undefined): boolean {
  return value !== undefined && /^eip155:\d+\/erc20:0x[0-9a-f]{40}$/iu.test(value);
}

const nativeAddressSentinels = new Set([
  "0x0000000000000000000000000000000000000000",
  "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
]);

function assertCandidateAssetIdentity(
  asset: Record<string, unknown>,
  expectedAssetId: string,
  field: "srcAsset" | "destAsset",
): void {
  const expected = /^eip155:(\d+)\/(?:erc20:(0x[0-9a-f]{40})|slip44:\d+)$/iu.exec(expectedAssetId);
  if (!expected) {
    throw parseError(`${field}.assetId`);
  }
  if (asset["assetId"] !== undefined) {
    const actualAssetId = requiredString(asset["assetId"], `${field}.assetId`);
    if (actualAssetId.toLowerCase() !== expectedAssetId.toLowerCase()) {
      throw parseError(`${field}.assetId`);
    }
  }
  const actualChainId = asset["chainId"];
  if (
    actualChainId === undefined
    || requiredSafeInteger(actualChainId, `${field}.chainId`) !== Number(expected[1])
  ) {
    throw parseError(`${field}.chainId`);
  }
  const expectedAddress = expected[2];
  if (expectedAddress !== undefined) {
    if (asset["address"] === undefined) {
      throw parseError(`${field}.address`);
    }
    const actualAddress = requiredString(asset["address"], `${field}.address`);
    if (actualAddress.toLowerCase() !== expectedAddress.toLowerCase()) {
      throw parseError(`${field}.address`);
    }
  } else if (asset["address"] !== undefined) {
    const actualAddress = requiredString(asset["address"], `${field}.address`).toLowerCase();
    if (!nativeAddressSentinels.has(actualAddress)) {
      throw parseError(`${field}.address`);
    }
  }
}

function candidateEconomics(
  candidate: Record<string, unknown>,
  input: QuoteSwapInput,
  expectedSourceAmountInput?: bigint,
): {
  destAssetAmountRaw: string;
  minDestAssetAmountRaw: string;
  buyDecimals?: number;
  sourceUsdValue?: string;
  estimatedFeesUsd: string;
  gasEconomics: AgentWalletGasEconomics;
} {
  const srcAsset = requiredRecord(candidate["srcAsset"], "srcAsset");
  const srcDecimals = requiredSafeInteger(srcAsset["decimals"], "srcAsset.decimals");
  if (srcDecimals < 0 || srcDecimals > 36) {
    throw parseError("srcAsset.decimals");
  }
  const destAsset = requiredRecord(candidate["destAsset"], "destAsset");
  let buyDecimals: number | undefined;
  if (destAsset["decimals"] !== undefined) {
    const parsedDestDecimals = requiredSafeInteger(destAsset["decimals"], "destAsset.decimals");
    if (parsedDestDecimals < 0 || parsedDestDecimals > 36) {
      throw parseError("destAsset.decimals");
    }
    buyDecimals = parsedDestDecimals;
  }
  const expectedSourceAmount = expectedSourceAmountInput
    ?? decimalToRawAmountExact(input.amount, srcDecimals);
  const sourceAmountRaw = requiredString(candidate["srcAssetAmount"], "srcAssetAmount");
  const sourceAmount = parseUint256DecimalString(sourceAmountRaw);
  if (expectedSourceAmount === undefined || sourceAmount === undefined || sourceAmount <= 0n) {
    throw parseError("srcAssetAmount");
  }

  const gasIncluded = requiredBoolean(candidate["gasIncluded"], "gasIncluded");
  const gasIncluded7702 = requiredBoolean(candidate["gasIncluded7702"], "gasIncluded7702");
  const gasSponsored = optionalBoolean(candidate["gasSponsored"], "gasSponsored") ?? false;
  const includedGas = gasIncluded || gasIncluded7702;
  if (
    sourceAmount > expectedSourceAmount
    || (!includedGas && sourceAmount !== expectedSourceAmount)
  ) {
    throw parseError("srcAssetAmount");
  }

  const destinationRaw = requiredRawAmountField(candidate, "destAssetAmount", "destAssetAmountRaw");
  const minimumRaw = requiredRawAmountField(candidate, "minDestAssetAmount", "minDestAssetAmountRaw");
  const destination = parseUint256DecimalString(destinationRaw);
  const minimum = parseUint256DecimalString(minimumRaw);
  const reviewedMinimum = destination === undefined
    ? undefined
    : minimumRawAmountForSlippage(destination, input.slippagePercent);
  if (
    destination === undefined ||
    minimum === undefined ||
    destination <= 0n ||
    minimum <= 0n ||
    minimum > destination ||
    reviewedMinimum === undefined ||
    minimum < reviewedMinimum
  ) {
    throw parseError("destinationAmount");
  }
  const sourceUsdValue = quoteSourceUsdValue(candidate);

  const feeData = requiredFeeDataRecord(candidate["feeData"], "feeData");
  const feeEntries = Object.values(feeData);
  if (feeEntries.length === 0) {
    throw parseError("estimatedFeesUsd");
  }
  const sourceAssetHash = assetIdentityHash(srcAsset, "srcAsset");
  let estimatedFeesUsd = "0";
  for (const [name, entry] of Object.entries(feeData)) {
    const fee = requiredRecord(entry, "feeData");
    estimatedFeesUsd = addDecimalStrings(
      estimatedFeesUsd,
      feeUsdValue(fee, `feeData.${name}`, sourceAssetHash, expectedSourceAmount, input),
    );
  }
  const serviceFee = optionalRecord(feeData["metabridge"], "feeData.metabridge");
  const transactionFee = optionalRecord(feeData["txFee"], "feeData.txFee");
  if (!includedGas && transactionFee) {
    throw parseError("feeData.txFee");
  }

  const networkFeeValue = candidate["networkFee"];
  let networkFee: AgentWalletGasEconomics["networkFee"];
  if (includedGas) {
    if (networkFeeValue !== undefined) {
      const informationalNetworkFee = requiredRecord(networkFeeValue, "networkFee");
      const informationalNetworkFeeSymbol = requiredNetworkFeeSymbol(informationalNetworkFee, "networkFee");
      assertNativeNetworkFeeSymbol(input, informationalNetworkFeeSymbol);
      const informationalNetworkFeeAmount = optionalNetworkFeeAmount(
        networkFeeAmountValue(informationalNetworkFee),
        "networkFee.amount",
        informationalNetworkFeeSymbol,
      );
      if (
        informationalNetworkFeeAmount === undefined
        && !isUsdNetworkFeeDisplay(networkFeeAmountValue(informationalNetworkFee))
        && !isSourceTokenNetworkFeeDisplay(networkFeeAmountValue(informationalNetworkFee), input.fromSymbol)
      ) {
        throw parseError("networkFee.amount", networkFeeAmountValue(informationalNetworkFee), informationalNetworkFeeSymbol, input.fromSymbol);
      }
    }
  } else if (networkFeeValue !== undefined) {
    const rawNetworkFee = requiredRecord(networkFeeValue, "networkFee");
    const networkFeeSymbol = requiredNetworkFeeSymbol(rawNetworkFee, "networkFee");
    assertNativeNetworkFeeSymbol(input, networkFeeSymbol);
    const rawNetworkFeeAmountValue = networkFeeAmountValue(rawNetworkFee);
    const networkFeeAmount = optionalNetworkFeeAmount(rawNetworkFeeAmountValue, "networkFee.amount", networkFeeSymbol);
    if (networkFeeAmount !== undefined) {
      networkFee = {
        amount: networkFeeAmount,
        symbol: networkFeeSymbol,
      };
    } else if (
      compareDecimalStrings(estimatedFeesUsd, "0") <= 0
      || !isUsdNetworkFeeDisplay(rawNetworkFeeAmountValue)
        && !isSourceTokenNetworkFeeDisplay(rawNetworkFeeAmountValue, input.fromSymbol)
    ) {
      throw parseError(
        "networkFee.amount",
        rawNetworkFeeAmountValue,
        networkFeeSymbol,
        input.fromSymbol,
        compareDecimalStrings(estimatedFeesUsd, "0") > 0 ? "positive" : "zero-or-missing",
      );
    }
  } else if (compareDecimalStrings(estimatedFeesUsd, "0") <= 0) {
    throw parseError("networkFee");
  }

  const breakdown = optionalRecord(candidate["gasIncludedBreakdown"], "gasIncludedBreakdown");
  if (!includedGas && breakdown) {
    throw parseError("gasIncludedBreakdown");
  }
  if (includedGas && (sourceAmount < expectedSourceAmount || transactionFee) && !breakdown) {
    throw parseError("gasIncludedBreakdown");
  }
  if (breakdown) {
    if (
      requiredString(breakdown["totalSrcAssetAmount"], "gasIncludedBreakdown.totalSrcAssetAmount")
        !== expectedSourceAmount.toString()
      || requiredString(breakdown["swapSrcAssetAmount"], "gasIncludedBreakdown.swapSrcAssetAmount")
        !== sourceAmountRaw
    ) {
      throw parseError("gasIncludedBreakdown");
    }
    assertOptionalCanonicalFeeMatch(
      breakdown["gaslessRelayFee"],
      transactionFee,
      "gasIncludedBreakdown.gaslessRelayFee",
    );
    assertOptionalCanonicalFeeMatch(
      breakdown["serviceFee"],
      serviceFee,
      "gasIncludedBreakdown.serviceFee",
    );
  }
  const feePricingContext = { sourceAssetHash, expectedSourceAmount, input };
  const serviceFeeToken = parseOptionalFeeToken(serviceFee, "feeData.metabridge", feePricingContext);
  const transactionFeeToken = transactionFee
    ? parseFeeToken(transactionFee, "feeData.txFee", feePricingContext)
    : undefined;

  const gasEconomics: AgentWalletGasEconomics = {
    paymentMode: gasIncluded7702
      ? "gasless-relay"
      : gasIncluded
        ? "gas-included"
        : "native",
    gasSponsored,
    gasIncluded,
    gasIncluded7702,
    sourceAssetHash,
    totalSourceAmountRaw: expectedSourceAmount.toString(),
    swapSourceAmountRaw: sourceAmountRaw,
    serviceFeeUsd: serviceFee
      ? feeUsdValue(serviceFee, "feeData.metabridge", sourceAssetHash, expectedSourceAmount, input)
      : "0",
    gaslessRelayFeeUsd: transactionFee
      ? feeUsdValue(transactionFee, "feeData.txFee", sourceAssetHash, expectedSourceAmount, input)
      : "0",
    feeUsdCoverage: includedGas || !networkFee ? "complete" : "network-fee-unpriced",
    ...(networkFee ? { networkFee } : {}),
    ...(serviceFeeToken ? { serviceFeeToken } : {}),
    ...(transactionFeeToken ? { feeToken: transactionFeeToken } : {}),
  };

  return {
    destAssetAmountRaw: destinationRaw,
    minDestAssetAmountRaw: minimumRaw,
    ...(buyDecimals === undefined ? {} : { buyDecimals }),
    ...(sourceUsdValue ? { sourceUsdValue } : {}),
    estimatedFeesUsd,
    gasEconomics,
  };
}

function quoteSourceUsdValue(candidate: Record<string, unknown>): string | undefined {
  const priceData = optionalRecord(candidate["priceData"], "priceData");
  if (!priceData || priceData["totalFromAmountUsd"] === undefined) {
    return undefined;
  }
  return requiredDecimal(priceData["totalFromAmountUsd"], "priceData.totalFromAmountUsd");
}

function requiredRecord(value: unknown, field: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw parseError(field);
  }
  return value;
}

function requiredFeeDataRecord(value: unknown, field: string): Record<string, unknown> {
  if (isRecord(value)) {
    return value;
  }
  if (!Array.isArray(value) || value.length === 0 || value.length > 64) {
    throw parseError(field);
  }
  const normalized: Record<string, unknown> = {};
  value.forEach((entry, index) => {
    const fee = requiredRecord(entry, `${field}.${index}`);
    const name = optionalFeeDataEntryName(fee, index);
    if (normalized[name] !== undefined) {
      throw parseError(`${field}.${name}`);
    }
    normalized[name] = fee;
  });
  return normalized;
}

function optionalFeeDataEntryName(entry: Record<string, unknown>, index: number): string {
  for (const key of ["name", "type", "kind", "feeType", "id", "key", "label"] as const) {
    if (entry[key] !== undefined) {
      return requiredSymbol(entry[key], `feeData.${index}.${key}`);
    }
  }
  return `entry${index}`;
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 1_024) {
    throw parseError(field);
  }
  return value;
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  return requiredString(value, field);
}

function optionalQuoteHandle(value: Record<string, unknown>, field: "quoteId"): string | undefined {
  const quoteId = value["quoteId"];
  if (quoteId !== undefined) {
    return requiredString(quoteId, field);
  }
  const id = value["id"];
  if (id !== undefined) {
    return requiredString(id, field);
  }
  return undefined;
}

function requiredQuoteHandle(value: Record<string, unknown>, field: "quoteId"): string {
  const quoteId = optionalQuoteHandle(value, field);
  if (quoteId === undefined) {
    throw parseError(field, value);
  }
  return quoteId;
}

function requiredSymbol(value: unknown, field: string): string {
  const symbol = requiredString(value, field);
  if (symbol.length > 32 || !/^[a-zA-Z0-9._+:-]+$/u.test(symbol)) {
    throw parseError(field);
  }
  return symbol;
}

function requiredNetworkFeeSymbol(value: Record<string, unknown>, field: string): string {
  const symbol = optionalNetworkFeeSymbol(value);
  if (symbol !== undefined) {
    return symbol;
  }
  throw parseError(`${field}.symbol`, value);
}

function requiredBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw parseError(field);
  }
  return value;
}

function optionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined) {
    return undefined;
  }
  return requiredBoolean(value, field);
}

function optionalRecord(
  value: unknown,
  field: string,
): Record<string, unknown> | undefined {
  if (value === undefined) {
    return undefined;
  }
  return requiredRecord(value, field);
}

function requiredSafeInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw parseError(field);
  }
  return value;
}

function requiredDecimal(value: unknown, field: string): string {
  const normalized = typeof value === "number"
    ? decimalStringFromFiniteNumber(value)
    : value;
  if (typeof normalized !== "string" || !isBoundedUnsignedDecimalString(normalized)) {
    throw parseError(field);
  }
  return normalized;
}

function requiredNetworkFeeAmount(value: unknown, field: string, expectedSymbol?: string): string {
  const amount = optionalNetworkFeeAmount(value, field, expectedSymbol);
  if (amount !== undefined) {
    return amount;
  }
  throw parseError(field, value, expectedSymbol);
}

function networkFeeAmountValue(value: Record<string, unknown>): unknown {
  for (const key of networkFeeValueKeys) {
    if (value[key] !== undefined) {
      return value[key];
    }
  }
  if (
    value["decimals"] !== undefined
    && ["amountRaw", "rawAmount", "valueRaw", "wei", "amountWei"].some((key) => value[key] !== undefined)
  ) {
    return value;
  }
  return undefined;
}

function optionalNetworkFeeAmount(value: unknown, field: string, expectedSymbol?: string): string | undefined {
  const direct = optionalDecimal(value);
  if (direct !== undefined) {
    return direct;
  }
  if (isRecord(value)) {
    const rawAmount = optionalRawNetworkFeeAmount(value, field);
    if (rawAmount !== undefined) {
      return rawAmount;
    }
    for (const key of networkFeeValueKeys) {
      if (value[key] !== undefined) {
        return requiredNetworkFeeAmount(value[key], `${field}.${key}`, expectedSymbol);
      }
    }
  }
  if (typeof value === "string") {
    const match =
      /^\s*(?:[~<]\s*)?(\d+(?:\.\d+)?)(?:\s*([a-zA-Z0-9._+:-]{1,32}))?(?:\s*\([^)]{0,64}\))?\s*$/u.exec(value);
    const unit = match?.[2];
    if (
      match?.[1]
      && isBoundedUnsignedDecimalString(match[1])
      && (!unit || !expectedSymbol || networkFeeUnitMatchesSymbol(unit, expectedSymbol))
    ) {
      return match[1];
    }
    const prefixedMatch =
      /^\s*([a-zA-Z0-9._+-]{1,32}(?::[0-9]{1,10})?)\s*:?\s*(?:[~<]\s*)?(\d+(?:\.\d+)?)(?:\s*\([^)]{0,64}\))?\s*$/u.exec(value);
    const prefixedUnit = prefixedMatch?.[1];
    if (
      prefixedMatch?.[2]
      && isBoundedUnsignedDecimalString(prefixedMatch[2])
      && expectedSymbol
      && prefixedUnit
      && networkFeeUnitMatchesSymbol(prefixedUnit, expectedSymbol)
    ) {
      return prefixedMatch[2];
    }
  }
  return undefined;
}

function optionalNetworkFeeSymbol(value: unknown): string | undefined {
  if (isRecord(value)) {
    for (const key of networkFeeSymbolKeys) {
      if (value[key] !== undefined) {
        return requiredSymbol(value[key], "networkFee.symbol");
      }
    }
    for (const key of ["asset", "token", "nativeToken", "currencyInfo"] as const) {
      const nested = optionalNetworkFeeSymbol(value[key]);
      if (nested !== undefined) {
        return nested;
      }
    }
    for (const key of networkFeeValueKeys) {
      const nested = optionalNetworkFeeSymbol(value[key]);
      if (nested !== undefined) {
        return nested;
      }
    }
    return undefined;
  }
  if (typeof value !== "string") {
    return undefined;
  }
  const suffixMatch =
    /^\s*(?:[~<]\s*)?\d+(?:\.\d+)?\s*([a-zA-Z0-9._+:-]{1,32})(?:\s*\([^)]{0,64}\))?\s*$/u.exec(value);
  if (suffixMatch?.[1]) {
    return requiredSymbol(suffixMatch[1], "networkFee.symbol");
  }
  const prefixMatch =
    /^\s*([a-zA-Z0-9._+-]{1,32}(?::[0-9]{1,10})?)\s*:?\s*(?:[~<]\s*)?\d+(?:\.\d+)?(?:\s*\([^)]{0,64}\))?\s*$/u.exec(value);
  return prefixMatch?.[1] ? requiredSymbol(prefixMatch[1], "networkFee.symbol") : undefined;
}

function isUsdNetworkFeeDisplay(value: unknown): boolean {
  if (isRecord(value)) {
    for (const key of networkFeeValueKeys) {
      if (value[key] !== undefined && isUsdNetworkFeeDisplay(value[key])) {
        return true;
      }
    }
    return false;
  }
  if (typeof value !== "string") {
    return false;
  }
  const suffixMatch =
    /^\s*(?:[~<]\s*)?(\d+(?:\.\d+)?)\s*usd(?:\s*\([^)]{0,64}\))?\s*$/iu.exec(value);
  if (suffixMatch?.[1] && isBoundedUnsignedDecimalString(suffixMatch[1])) {
    return true;
  }
  const prefixMatch =
    /^\s*(?:usd|\$)\s*:?\s*(?:[~<]\s*)?(\d+(?:\.\d+)?)(?:\s*\([^)]{0,64}\))?\s*$/iu.exec(value);
  return Boolean(prefixMatch?.[1] && isBoundedUnsignedDecimalString(prefixMatch[1]));
}

function isSourceTokenNetworkFeeDisplay(value: unknown, sourceSymbol: string): boolean {
  if (isRecord(value)) {
    for (const key of networkFeeValueKeys) {
      if (value[key] !== undefined && isSourceTokenNetworkFeeDisplay(value[key], sourceSymbol)) {
        return true;
      }
    }
    return false;
  }
  if (typeof value !== "string") {
    return false;
  }
  const unit = safeStringUnit(value);
  return Boolean(unit && unit.toLowerCase() === sourceSymbol.toLowerCase());
}

function networkFeeUnitMatchesSymbol(unit: string, expectedSymbol: string): boolean {
  const normalizedUnit = unit.toLowerCase();
  const normalizedSymbol = expectedSymbol.toLowerCase();
  return normalizedUnit === normalizedSymbol || normalizedUnit.startsWith(`${normalizedSymbol}:`) && /^:[0-9]{1,10}$/u.test(unit.slice(expectedSymbol.length));
}

function assertNativeNetworkFeeSymbol(input: QuoteSwapInput, symbol: string): void {
  const parts = symbol.split(":");
  if (parts.length > 2) {
    throw parseError("networkFee.symbol");
  }
  const [baseSymbol, qualifiedChainId] = parts;
  if (
    baseSymbol
    && (
      nativeNetworkFeeSymbolMatchesChain(input.fromChainId, baseSymbol, qualifiedChainId)
      || nativeNetworkFeeSymbolMatchesChain(input.toChainId, baseSymbol, qualifiedChainId)
    )
  ) {
    return;
  }
  throw parseError("networkFee.symbol");
}

function nativeNetworkFeeSymbolMatchesChain(
  chainId: number,
  symbol: string,
  qualifiedChainId: string | undefined,
): boolean {
  return (
    areNativeTokenSymbolsEquivalentForChain(chainId, symbol, symbol)
    && (qualifiedChainId === undefined || qualifiedChainId === String(chainId))
  );
}

function optionalRawNetworkFeeAmount(value: Record<string, unknown>, field: string): string | undefined {
  const decimalsValue = value["decimals"];
  if (decimalsValue === undefined) {
    return undefined;
  }
  const decimals = requiredSafeInteger(decimalsValue, `${field}.decimals`);
  if (decimals > 36) {
    throw parseError(`${field}.decimals`, decimalsValue);
  }
  for (const key of ["amountRaw", "rawAmount", "valueRaw", "wei", "amountWei"] as const) {
    if (value[key] === undefined) {
      continue;
    }
    const amountRaw = parseUint256DecimalString(value[key]);
    if (amountRaw === undefined) {
      throw parseError(`${field}.${key}`, value[key]);
    }
    return formatRawAmount(amountRaw.toString(), decimals);
  }
  return undefined;
}

function optionalDecimal(value: unknown): string | undefined {
  const normalized = typeof value === "number"
    ? decimalStringFromFiniteNumber(value)
    : value;
  return typeof normalized === "string" && isBoundedUnsignedDecimalString(normalized)
    ? normalized
    : undefined;
}

function decimalStringFromFiniteNumber(value: number): string | undefined {
  if (!Number.isFinite(value) || value < 0) {
    return undefined;
  }
  if (Number.isInteger(value) && Number.isSafeInteger(value)) {
    return String(value);
  }
  const fixed = value.toFixed(18);
  if (value > 0 && /^0\.0+$/u.test(fixed)) {
    return undefined;
  }
  const normalized = fixed.replace(/(\.\d*?)0+$/u, "$1").replace(/\.$/u, "");
  return isBoundedUnsignedDecimalString(normalized) ? normalized : undefined;
}

function requiredSlippage(value: unknown): string {
  const normalized = typeof value === "number" && Number.isFinite(value)
    ? String(value)
    : value;
  if (
    typeof normalized !== "string"
    || !isBoundedUnsignedDecimalString(normalized)
    || compareDecimalStrings(normalized, "100") > 0
  ) {
    throw parseError("slippage");
  }
  return normalized;
}

function feeUsdValue(
  fee: Record<string, unknown>,
  field: string,
  sourceAssetHash: string,
  expectedSourceAmount: bigint,
  input: QuoteSwapInput,
): string {
  const direct = optionalFeeUsdValue(fee, field);
  if (direct !== undefined) {
    return direct;
  }
  const estimated = estimateSourceFeeUsd(fee, field, sourceAssetHash, expectedSourceAmount, input);
  if (estimated === undefined) {
    throw parseError(`${field}.usd`, fee);
  }
  return estimated;
}

function optionalFeeUsdValue(fee: Record<string, unknown>, field: string): string | undefined {
  let value: string | undefined;
  for (const key of feeUsdKeys) {
    const candidate = fee[key];
    if (candidate === undefined) {
      continue;
    }
    const normalized = requiredUsdFeeAmount(candidate, `${field}.${key}`);
    if (value !== undefined && compareDecimalStrings(value, normalized) !== 0) {
      throw parseError(`${field}.usd`, fee);
    }
    value = normalized;
  }
  return value;
}

function requiredUsdFeeAmount(value: unknown, field: string): string {
  const direct = optionalDecimal(value);
  if (direct !== undefined) {
    return direct;
  }
  const display = optionalUsdDisplayAmount(value, field);
  if (display !== undefined) {
    return display;
  }
  throw parseError(field, value);
}

function optionalUsdDisplayAmount(value: unknown, field: string): string | undefined {
  if (isRecord(value)) {
    for (const key of ["amount", "value", "humanAmount", "formatted", "display"] as const) {
      if (value[key] !== undefined) {
        return requiredUsdFeeAmount(value[key], `${field}.${key}`);
      }
    }
    return undefined;
  }
  if (typeof value !== "string") {
    return undefined;
  }
  const suffixMatch =
    /^\s*(?:[~<]\s*)?(\d+(?:\.\d+)?)\s*usd(?:\s*\([^)]{0,64}\))?\s*$/iu.exec(value);
  if (suffixMatch?.[1] && isBoundedUnsignedDecimalString(suffixMatch[1])) {
    return suffixMatch[1];
  }
  const prefixMatch =
    /^\s*(?:usd|\$)\s*:?\s*(?:[~<]\s*)?(\d+(?:\.\d+)?)(?:\s*\([^)]{0,64}\))?\s*$/iu.exec(value);
  if (prefixMatch?.[1] && isBoundedUnsignedDecimalString(prefixMatch[1])) {
    return prefixMatch[1];
  }
  return undefined;
}

function estimateSourceFeeUsd(
  fee: Record<string, unknown>,
  field: string,
  sourceAssetHash: string,
  expectedSourceAmount: bigint,
  input: QuoteSwapInput,
): string | undefined {
  if (
    !input.sourceUsdValue ||
    !isBoundedUnsignedDecimalString(input.sourceUsdValue) ||
    expectedSourceAmount <= 0n ||
    !isRecord(fee["asset"])
  ) {
    return undefined;
  }
  const amountRaw = parseUint256DecimalString(fee["amount"]);
  if (amountRaw === undefined) {
    return undefined;
  }
  if (amountRaw === 0n) {
    return "0";
  }
  const feeAssetHash = assetIdentityHash(fee["asset"], `${field}.asset`);
  if (feeAssetHash !== sourceAssetHash) {
    return undefined;
  }
  return prorateUsdValueRoundedUp(input.sourceUsdValue, amountRaw, expectedSourceAmount);
}

function prorateUsdValueRoundedUp(
  usdValue: string,
  numeratorRaw: bigint,
  denominatorRaw: bigint,
): string | undefined {
  const usd = decimalFraction(usdValue);
  if (!usd || denominatorRaw <= 0n) {
    return undefined;
  }
  const outputDecimals = 18;
  const numerator = usd.units * numeratorRaw * (10n ** BigInt(outputDecimals));
  const denominator = denominatorRaw * (10n ** BigInt(usd.scale));
  const roundedUp = (numerator + denominator - 1n) / denominator;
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

function parseOptionalFeeToken(
  fee: Record<string, unknown> | undefined,
  field: string,
  context: {
    sourceAssetHash: string;
    expectedSourceAmount: bigint;
    input: QuoteSwapInput;
  },
): NonNullable<AgentWalletGasEconomics["serviceFeeToken"]> | undefined {
  const amount = parseUint256DecimalString(fee?.["amount"]);
  if (
    !fee
    || !isRecord(fee["asset"])
    || amount === undefined
    || amount <= 0n
  ) {
    return undefined;
  }
  return parseFeeToken(fee, field, context);
}

function parseFeeToken(
  fee: Record<string, unknown>,
  field: string,
  context?: {
    sourceAssetHash: string;
    expectedSourceAmount: bigint;
    input: QuoteSwapInput;
  },
): NonNullable<AgentWalletGasEconomics["feeToken"]> {
  const asset = requiredRecord(fee["asset"], `${field}.asset`);
  const chainId = requiredSafeInteger(asset["chainId"], `${field}.asset.chainId`);
  const decimals = requiredSafeInteger(asset["decimals"], `${field}.asset.decimals`);
  if (chainId <= 0 || decimals < 0 || decimals > 36) {
    throw parseError(`${field}.asset`);
  }
  const amountRaw = requiredString(fee["amount"], `${field}.amount`);
  const amount = parseUint256DecimalString(amountRaw);
  if (amount === undefined || amount <= 0n) {
    throw parseError(`${field}.amount`);
  }
  const assetHash = assetIdentityHash(asset, `${field}.asset`);
  const usd = context
    ? feeUsdValue(fee, field, context.sourceAssetHash, context.expectedSourceAmount, context.input)
    : requiredDecimal(fee["usd"], `${field}.usd`);
  return {
    chainId,
    symbol: requiredSymbol(asset["symbol"], `${field}.asset.symbol`),
    decimals,
    amountRaw,
    amount: formatRawAmount(amountRaw, decimals),
    usd,
    assetHash,
  };
}

function assetIdentityHash(asset: Record<string, unknown>, field: string): string {
  const identity = {
    ...(asset["address"] === undefined
      ? {}
      : { address: requiredString(asset["address"], `${field}.address`).toLowerCase() }),
    ...(asset["assetId"] === undefined
      ? {}
      : { assetId: requiredString(asset["assetId"], `${field}.assetId`).toLowerCase() }),
    ...(asset["chainId"] === undefined
      ? {}
      : { chainId: requiredSafeInteger(asset["chainId"], `${field}.chainId`) }),
    decimals: requiredSafeInteger(asset["decimals"], `${field}.decimals`),
    symbol: requiredSymbol(asset["symbol"], `${field}.symbol`).toUpperCase(),
  };
  return sha256(canonicalJson(identity));
}

function formatRawAmount(value: string, decimals: number): string {
  if (decimals === 0) {
    return value;
  }
  const padded = value.padStart(decimals + 1, "0");
  const integer = padded.slice(0, -decimals);
  const fraction = padded.slice(-decimals).replace(/0+$/u, "");
  return fraction.length === 0 ? integer : `${integer}.${fraction}`;
}

function assertOptionalCanonicalFeeMatch(
  actual: unknown,
  expected: Record<string, unknown> | undefined,
  field: string,
): void {
  if (actual === undefined && expected === undefined) {
    return;
  }
  if (
    actual === undefined
    || expected === undefined
    || canonicalJson(requiredRecord(actual, field)) !== canonicalJson(expected)
  ) {
    throw parseError(field, actual);
  }
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function withoutQuoteId(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "quoteId" && key !== "id"));
}

function withoutQuoteIdAndRawAmountAliases(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([key]) =>
    key !== "quoteId" &&
    key !== "id" &&
    key !== "destAssetAmountRaw" &&
    key !== "minDestAssetAmountRaw"
  ));
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalValue(value));
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalValue);
  }
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, canonicalValue(item)]),
    );
  }
  return value;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseError(
  field: string,
  value?: unknown,
  expectedSymbol?: string,
  sourceSymbol?: string,
  feeUsdEvidence?: SafeValueShape["feeUsdEvidence"],
): SweepDustError {
  return new SweepDustError(
    "MetaMask Agent Wallet all-quotes output is invalid",
    "AGENT_WALLET_PARSE_FAILED",
    {
      field,
      ...(arguments.length > 1
        ? { valueShape: safeValueShape(value, expectedSymbol, sourceSymbol, feeUsdEvidence) }
        : {}),
    },
  );
}

function safeValueShape(
  value: unknown,
  expectedSymbol?: string,
  sourceSymbol?: string,
  feeUsdEvidence?: SafeValueShape["feeUsdEvidence"],
): SafeValueShape {
  if (value === undefined) {
    return { type: "undefined" };
  }
  if (value === null) {
    return { type: "null" };
  }
  if (Array.isArray(value)) {
    return { type: "array", itemCount: countBucket(value.length) };
  }
  if (typeof value === "string") {
    return {
      type: "string",
      stringLength: stringLengthBucket(value.length),
      stringPattern: safeStringPattern(value),
      ...(expectedSymbol
        ? {
          stringUnitRelation: safeStringUnitRelation(value, expectedSymbol),
          stringUnitCategory: safeStringUnitCategory(value, expectedSymbol),
        }
        : {}),
      ...(sourceSymbol ? { stringSourceUnitRelation: safeStringSourceUnitRelation(value, sourceSymbol) } : {}),
      ...(feeUsdEvidence ? { feeUsdEvidence } : {}),
    };
  }
  if (typeof value === "number") {
    return { type: "number" };
  }
  if (typeof value === "boolean") {
    return { type: "boolean" };
  }
  if (isRecord(value)) {
    return {
      type: "object",
      keys: Array.from(new Set(Object.keys(value).map(safeShapeKey)))
        .sort((left, right) => left.localeCompare(right))
        .slice(0, 12),
    };
  }
  return { type: "object" };
}

function safeShapeKey(value: string): string {
  if (isUnsafePayloadShapeKey(value)) {
    return "unsafe-payload-key";
  }
  return /^[a-zA-Z][a-zA-Z0-9._-]{0,39}$/u.test(value) ? value : "unsafe-key";
}

function isUnsafePayloadShapeKey(value: string): boolean {
  const normalized = value.replace(/[^a-z0-9]/giu, "").toLowerCase();
  return [
    "authorization",
    "authorizationlist",
    "calldata",
    "call",
    "calls",
    "data",
    "permit",
    "pollingid",
    "providerrequest",
    "quoteid",
    "rawdiagnostic",
    "rawdiagnostics",
    "recipient",
    "spender",
    "target",
    "to",
    "tokenaddress",
    "transactionhash",
    "transactionid",
    "transactionrequest",
    "txhash",
    "useroperation",
    "value",
  ].includes(normalized);
}

function assertNoRawExecutionPayloadFields(value: unknown, field: string, depth = 0): void {
  if (depth > 16) {
    throw parseError(field);
  }
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      assertNoRawExecutionPayloadFields(item, `${field}.${index}`, depth + 1);
    }
    return;
  }
  if (!isRecord(value)) {
    return;
  }
  for (const [key, item] of Object.entries(value)) {
    if (isRawExecutionPayloadKey(key)) {
      throw parseError(field);
    }
    assertNoRawExecutionPayloadFields(item, `${field}.${safeShapeKey(key)}`, depth + 1);
  }
}

function isRawExecutionPayloadKey(value: string): boolean {
  const normalized = value.replace(/[^a-z0-9]/giu, "").toLowerCase();
  return [
    "authorization",
    "authorizationlist",
    "calldata",
    "call",
    "calls",
    "data",
    "permit",
    "permitdata",
    "providerrequest",
    "recipient",
    "spender",
    "target",
    "to",
    "transactionrequest",
    "useroperation",
  ].includes(normalized);
}

function countBucket(value: number): SafeValueShapeItemCount {
  if (value === 0) {
    return "0";
  }
  if (value <= 4) {
    return "1-4";
  }
  if (value <= 16) {
    return "5-16";
  }
  return ">16";
}

function stringLengthBucket(value: number): SafeValueShapeStringLength {
  if (value === 0) {
    return "0";
  }
  if (value <= 32) {
    return "1-32";
  }
  if (value <= 128) {
    return "33-128";
  }
  return ">128";
}

function safeStringPattern(value: string): SafeValueShapeStringPattern {
  const trimmed = value.trim();
  if (/^\d+(?:\.\d+)?$/u.test(trimmed)) {
    return "numeric";
  }
  if (/^(?:[~<]\s*)?\d+(?:\.\d+)?\s*[a-zA-Z0-9._+:-]{1,32}(?:\s*\([^)]{0,64}\))?$/u.test(trimmed)) {
    return "amount-unit";
  }
  if (/^[a-zA-Z0-9._+-]{1,32}\s*:?\s*(?:[~<]\s*)?\d+(?:\.\d+)?(?:\s*\([^)]{0,64}\))?$/u.test(trimmed)) {
    return "unit-amount";
  }
  if (/^(?:[$€£]|usd|eur|gbp)\s*\d+(?:\.\d+)?$/iu.test(trimmed)) {
    return "currency-prefixed";
  }
  return /\d/u.test(trimmed) ? "digits" : "other";
}

function safeStringUnitRelation(value: string, expectedSymbol: string): SafeValueShapeStringUnitRelation {
  if (!expectedSymbol) {
    return "missing-symbol";
  }
  const unit = safeStringUnit(value);
  if (!unit) {
    return "no-unit";
  }
  return networkFeeUnitMatchesSymbol(unit, expectedSymbol)
    ? "matches-symbol"
    : "differs-symbol";
}

function safeStringUnitCategory(value: string, expectedSymbol: string): SafeValueShapeStringUnitCategory {
  if (!expectedSymbol) {
    return "missing-symbol";
  }
  const unit = safeStringUnit(value);
  if (!unit) {
    return "no-unit";
  }
  if (unit.toLowerCase() === expectedSymbol.toLowerCase()) {
    return "expected-symbol";
  }
  if (networkFeeUnitMatchesSymbol(unit, expectedSymbol)) {
    return "expected-symbol-chain-qualified";
  }
  if (/^(?:usd|eur|gbp)$/iu.test(unit)) {
    return "known-fiat";
  }
  if (/^[a-zA-Z][a-zA-Z0-9._+-]{0,31}:\d{1,10}$/u.test(unit)) {
    return "symbol-chain-qualified";
  }
  if (/^[a-zA-Z][a-zA-Z0-9._+-]{0,31}$/u.test(unit)) {
    return "symbol";
  }
  return "other";
}

function safeStringSourceUnitRelation(value: string, sourceSymbol: string): SafeValueShapeStringSourceUnitRelation {
  if (!sourceSymbol) {
    return "missing-source-symbol";
  }
  const unit = safeStringUnit(value);
  if (!unit) {
    return "no-unit";
  }
  return unit.toLowerCase() === sourceSymbol.toLowerCase()
    ? "matches-source-symbol"
    : "differs-source-symbol";
}

function safeStringUnit(value: string): string | undefined {
  const trimmed = value.trim();
  const suffixMatch =
    /^\s*(?:[~<]\s*)?\d+(?:\.\d+)?\s*([a-zA-Z0-9._+:-]{1,32})(?:\s*\([^)]{0,64}\))?\s*$/u.exec(trimmed);
  const prefixMatch =
    /^\s*([a-zA-Z0-9._+-]{1,32})\s*:?\s*(?:[~<]\s*)?\d+(?:\.\d+)?(?:\s*\([^)]{0,64}\))?\s*$/u.exec(trimmed);
  return suffixMatch?.[1] ?? prefixMatch?.[1];
}
