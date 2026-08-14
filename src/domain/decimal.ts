export const MAX_DECIMAL_STRING_LENGTH = 128;
const maxEvmUint256 = (1n << 256n) - 1n;

export function isBoundedUnsignedDecimalString(value: string): boolean {
  return value.length <= MAX_DECIMAL_STRING_LENGTH && /^\d+(?:\.\d+)?$/.test(value);
}

export function decimalToRawAmountExact(value: string, decimals: number): bigint | undefined {
  if (
    !isBoundedUnsignedDecimalString(value) ||
    !Number.isSafeInteger(decimals) ||
    decimals < 0 ||
    decimals > 255
  ) {
    return undefined;
  }
  const [integerPart = "0", fractionPart = ""] = value.split(".", 2);
  if (/[1-9]/u.test(fractionPart.slice(decimals))) {
    return undefined;
  }
  return parseUint256DecimalString(
    `${integerPart}${fractionPart.slice(0, decimals).padEnd(decimals, "0")}`,
  );
}

export function parseUint256DecimalString(value: unknown): bigint | undefined {
  if (typeof value !== "string" || !/^\d{1,78}$/u.test(value)) {
    return undefined;
  }
  const raw = BigInt(value);
  return isUint256Amount(raw) ? raw : undefined;
}

export function isUint256Amount(value: bigint): boolean {
  return value >= 0n && value <= maxEvmUint256;
}
