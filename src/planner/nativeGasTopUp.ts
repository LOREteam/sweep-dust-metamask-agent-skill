import { isBoundedUnsignedDecimalString } from "../domain/decimal.js";
import type { NativeBalance, UsdAmountString } from "../domain/types.js";
import {
  addDecimalStrings,
  compareDecimalStrings,
  subtractDecimalStrings,
} from "./profitability.js";

export interface NativeGasTopUpRequirement {
  targetChainId: number;
  fundingSourceChainId: number;
  fromSymbol: string;
  toSymbol: string;
  currentUsdValue: UsdAmountString;
  reserveUsd: UsdAmountString;
  reserveShortfallUsd: UsdAmountString;
  safetyBufferBps: number;
  bridgeAmountHuman: string;
  bridgeUsdValue: UsdAmountString;
}
export function buildNativeGasTopUpRequirement(input: {
  targetChainId: number;
  fundingSourceChainId: number;
  reserveUsd: UsdAmountString;
  fundingReserveUsd?: UsdAmountString;
  safetyBufferBps?: number;
  nativeBalances: NativeBalance[];
  nativeSymbolsByChainId: Map<number, string>;
}): NativeGasTopUpRequirement | undefined {
  if (input.targetChainId === input.fundingSourceChainId) {
    return undefined;
  }

  const targetSymbol = input.nativeSymbolsByChainId.get(input.targetChainId);
  const fundingSymbol = input.nativeSymbolsByChainId.get(input.fundingSourceChainId);
  if (!targetSymbol || !fundingSymbol) {
    return undefined;
  }

  const target = input.nativeBalances.find((balance) => balance.chainId === input.targetChainId);
  const funding = input.nativeBalances.find((balance) => balance.chainId === input.fundingSourceChainId);
  const currentUsdValue = target?.usdValue ?? "0";
  if (!isBoundedUnsignedDecimalString(currentUsdValue) || compareDecimalStrings(currentUsdValue, input.reserveUsd) >= 0) {
    return undefined;
  }
  if (!funding || !isUsablePriceReference(funding)) {
    return undefined;
  }

  const reserveShortfallUsd = compareDecimalStrings(currentUsdValue, "0") === 0
    ? input.reserveUsd
    : subtractDecimalStrings(input.reserveUsd, currentUsdValue);
  const safetyBufferBps = input.safetyBufferBps ?? 0;
  const bridgeUsdValue = applySafetyBufferBps(reserveShortfallUsd, safetyBufferBps);
  const minimumFundingUsdValue = addDecimalStrings(
    bridgeUsdValue,
    input.fundingReserveUsd ?? input.reserveUsd,
  );
  if (compareDecimalStrings(funding.usdValue, minimumFundingUsdValue) < 0) {
    return undefined;
  }

  const bridgeAmountHuman = nativeAmountForUsd({
    usdNeeded: bridgeUsdValue,
    referenceNativeAmount: funding.amount,
    referenceUsdValue: funding.usdValue,
  });

  if (compareDecimalStrings(bridgeAmountHuman, "0") <= 0) {
    return undefined;
  }

  return {
    targetChainId: input.targetChainId,
    fundingSourceChainId: input.fundingSourceChainId,
    fromSymbol: fundingSymbol,
    toSymbol: targetSymbol,
    currentUsdValue,
    reserveUsd: input.reserveUsd,
    reserveShortfallUsd,
    safetyBufferBps,
    bridgeAmountHuman,
    bridgeUsdValue,
  };
}

export function chooseNativeGasTopUpRequirement(input: {
  targetChainId: number;
  preferredFundingSourceChainId: number;
  candidateFundingSourceChainIds: number[];
  reserveUsd: UsdAmountString;
  safetyBufferBps?: number;
  nativeBalances: NativeBalance[];
  nativeSymbolsByChainId: Map<number, string>;
}): NativeGasTopUpRequirement | undefined {
  const fundingChainIds = [
    input.preferredFundingSourceChainId,
    ...input.candidateFundingSourceChainIds,
  ].filter((chainId, index, chainIds) =>
    chainId !== input.targetChainId && chainIds.indexOf(chainId) === index
  );

  for (const fundingSourceChainId of fundingChainIds) {
    const requirement = buildNativeGasTopUpRequirement({
      targetChainId: input.targetChainId,
      fundingSourceChainId,
      reserveUsd: input.reserveUsd,
      ...(input.safetyBufferBps === undefined ? {} : { safetyBufferBps: input.safetyBufferBps }),
      nativeBalances: input.nativeBalances,
      nativeSymbolsByChainId: input.nativeSymbolsByChainId,
    });
    if (requirement) {
      return requirement;
    }
  }

  return undefined;
}

export function nativeAmountForUsd(input: {
  usdNeeded: UsdAmountString;
  referenceNativeAmount: string;
  referenceUsdValue: UsdAmountString;
}): string {
  assertDecimal(input.usdNeeded, "usdNeeded");
  assertDecimal(input.referenceNativeAmount, "referenceNativeAmount");
  assertDecimal(input.referenceUsdValue, "referenceUsdValue");

  const scale = 18;
  const usdNeeded = toScaledBigInt(input.usdNeeded, scale);
  const referenceNativeAmount = toScaledBigInt(input.referenceNativeAmount, scale);
  const referenceUsdValue = toScaledBigInt(input.referenceUsdValue, scale);
  if (usdNeeded <= 0n || referenceNativeAmount <= 0n || referenceUsdValue <= 0n) {
    return "0";
  }

  const numerator = usdNeeded * referenceNativeAmount;
  const roundedUp = (numerator + referenceUsdValue - 1n) / referenceUsdValue;
  return fromScaledBigInt(roundedUp, scale);
}

function applySafetyBufferBps(value: UsdAmountString, safetyBufferBps: number): UsdAmountString {
  if (!Number.isSafeInteger(safetyBufferBps) || safetyBufferBps < 0 || safetyBufferBps > 10_000) {
    throw new Error("Invalid native gas top-up safety buffer bps");
  }
  if (safetyBufferBps === 0) {
    return value;
  }

  const scale = 18;
  const scaled = toScaledBigInt(value, scale);
  const buffered = (scaled * BigInt(10_000 + safetyBufferBps) + 9_999n) / 10_000n;
  return fromScaledBigInt(buffered, scale) as UsdAmountString;
}

function isUsablePriceReference(balance: NativeBalance): boolean {
  return isBoundedUnsignedDecimalString(balance.amount) &&
    isBoundedUnsignedDecimalString(balance.usdValue) &&
    compareDecimalStrings(balance.amount, "0") > 0 &&
    compareDecimalStrings(balance.usdValue, "0") > 0;
}

function assertDecimal(value: string, inputName: string): void {
  if (!isBoundedUnsignedDecimalString(value)) {
    throw new Error(`Invalid decimal ${inputName}`);
  }
}

function toScaledBigInt(value: string, scale: number): bigint {
  const [integer = "0", fraction = ""] = value.split(".", 2);
  return BigInt(`${integer}${fraction.slice(0, scale).padEnd(scale, "0")}`);
}

function fromScaledBigInt(value: bigint, scale: number): string {
  if (scale === 0) {
    return value.toString();
  }
  const raw = value.toString().padStart(scale + 1, "0");
  const integer = raw.slice(0, -scale).replace(/^0+/, "") || "0";
  const fraction = raw.slice(-scale).replace(/0+$/, "");
  return fraction ? `${integer}.${fraction}` : integer;
}
