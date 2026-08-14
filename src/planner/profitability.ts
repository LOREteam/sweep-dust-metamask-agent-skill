import { SweepDustError } from "../domain/errors.js";
import { MAX_DECIMAL_STRING_LENGTH, isBoundedUnsignedDecimalString } from "../domain/decimal.js";
import type { UsdAmountString } from "../domain/types.js";

interface DecimalParts {
  integer: string;
  fraction: string;
}

export function compareDecimalStrings(a: string, b: string): -1 | 0 | 1 {
  const aParts = parseDecimalString(a, "a");
  const bParts = parseDecimalString(b, "b");

  if (aParts.integer.length !== bParts.integer.length) {
    return aParts.integer.length < bParts.integer.length ? -1 : 1;
  }

  if (aParts.integer !== bParts.integer) {
    return aParts.integer < bParts.integer ? -1 : 1;
  }

  const fractionLength = Math.max(aParts.fraction.length, bParts.fraction.length);
  const aFraction = aParts.fraction.padEnd(fractionLength, "0");
  const bFraction = bParts.fraction.padEnd(fractionLength, "0");

  if (aFraction === bFraction) {
    return 0;
  }

  return aFraction < bFraction ? -1 : 1;
}

export function subtractDecimalStrings(a: string, b: string): string {
  parseDecimalString(a, "a");
  parseDecimalString(b, "b");

  if (compareDecimalStrings(b, a) > 0) {
    return "0";
  }

  const scale = maxFractionLength(a, b);
  const result = toScaledBigInt(a, scale) - toScaledBigInt(b, scale);
  return fromScaledBigInt(result, scale);
}

export function addDecimalStrings(a: string, b: string): string {
  parseDecimalString(a, "a");
  parseDecimalString(b, "b");

  const scale = maxFractionLength(a, b);
  const result = toScaledBigInt(a, scale) + toScaledBigInt(b, scale);
  return fromScaledBigInt(result, scale);
}

export function multiplyDecimalByPercent(value: string, percent: string): string {
  parseDecimalString(value, "value");
  parseDecimalString(percent, "percent");

  const scale = fractionLength(value) + fractionLength(percent) + 2;
  const result =
    toScaledBigInt(value, fractionLength(value)) *
    toScaledBigInt(percent, fractionLength(percent));
  return fromScaledBigInt(result, scale);
}

export function expectedNetUsd({
  grossUsd,
  estimatedFeesUsd,
}: {
  grossUsd: UsdAmountString;
  estimatedFeesUsd: UsdAmountString;
}): UsdAmountString {
  // Fee estimates can exceed small dust balances; MVP planning clamps net USD at zero.
  return subtractDecimalStrings(grossUsd, estimatedFeesUsd);
}

function parseDecimalString(value: string, inputName: string): DecimalParts {
  if (!isBoundedUnsignedDecimalString(value)) {
    throw new SweepDustError("Invalid non-negative decimal string", "INVARIANT_FAILED", {
      inputName,
      maxLength: MAX_DECIMAL_STRING_LENGTH,
    });
  }

  const [integerRaw = "", fraction = ""] = value.split(".", 2);
  return {
    integer: stripLeadingZeroes(integerRaw),
    fraction,
  };
}

function toScaledBigInt(value: string, scale: number): bigint {
  const { integer, fraction } = parseDecimalString(value, "value");
  return BigInt(`${integer}${fraction.padEnd(scale, "0")}`);
}

function fromScaledBigInt(value: bigint, scale: number): string {
  if (scale === 0) {
    return value.toString();
  }

  const raw = value.toString().padStart(scale + 1, "0");
  const integer = raw.slice(0, -scale);
  const fraction = raw.slice(-scale).replace(/0+$/, "");

  return fraction === "" ? integer : `${integer}.${fraction}`;
}

function maxFractionLength(a: string, b: string): number {
  return Math.max(fractionLength(a), fractionLength(b));
}

function fractionLength(value: string): number {
  return value.split(".", 2)[1]?.length ?? 0;
}

function stripLeadingZeroes(value: string): string {
  const stripped = value.replace(/^0+/, "");
  return stripped === "" ? "0" : stripped;
}
