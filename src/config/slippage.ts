import { isBoundedUnsignedDecimalString } from "../domain/decimal.js";

export const DEFAULT_SLIPPAGE_PERCENT = "0.5";
export const DEFAULT_MAX_SLIPPAGE_PERCENT = DEFAULT_SLIPPAGE_PERCENT;

export function minimumRawAmountForSlippage(
  expectedRaw: bigint,
  slippagePercent: string,
): bigint | undefined {
  if (expectedRaw < 0n || !isBoundedUnsignedDecimalString(slippagePercent)) {
    return undefined;
  }
  const [integerPart = "0", fractionPart = ""] = slippagePercent.split(".", 2);
  const scale = 10n ** BigInt(fractionPart.length);
  const slippageUnits = (BigInt(integerPart) * scale) + BigInt(fractionPart || "0");
  const percentUnits = 100n * scale;
  if (slippageUnits > percentUnits) {
    return undefined;
  }
  const numerator = expectedRaw * (percentUnits - slippageUnits);
  return numerator / percentUnits;
}
