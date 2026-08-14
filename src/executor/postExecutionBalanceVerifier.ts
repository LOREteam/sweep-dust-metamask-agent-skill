import { isUint256Amount, parseUint256DecimalString } from "../domain/decimal.js";
import { SweepDustError } from "../domain/errors.js";
import type { HexAddress, NativeBalance, SweepStep } from "../domain/types.js";

export interface PostExecutionSourceBalanceCheck {
  chainId: number;
  token: HexAddress;
  beforeBalanceRaw: string;
  sellAmountRaw: string;
}

export interface PostExecutionDestinationBalanceCheck {
  chainId: number;
  beforeBalanceRaw: string;
  /** Optional only for loading legacy checkpoints, which cannot verify terminal success. */
  minimumIncreaseRaw?: string;
}

export interface PostExecutionTokenBalanceReader {
  tokenBalanceRaw?(input: {
    chainId: number;
    token: HexAddress;
    account: HexAddress;
  }): Promise<bigint | undefined>;
}

export interface PostExecutionNativeBalanceReader {
  scanNativeBalances?(
    account: HexAddress,
    chainIds: number[],
  ): Promise<NativeBalance[]>;
}

export type PostExecutionSourceBalanceVerification =
  | { status: "verified" }
  | { status: "unavailable"; reason: "reader_unavailable" | "read_unavailable" }
  | { status: "not_reduced"; reason: "balance_not_reduced" };

export type PostExecutionDestinationBalanceCapture =
  | { status: "not_applicable" }
  | { status: "captured"; check: PostExecutionDestinationBalanceCheck }
  | { status: "unavailable"; reason: "reader_unavailable" | "read_unavailable" };

export type PostExecutionDestinationBalanceVerification =
  | { status: "verified" }
  | { status: "unavailable"; reason: "reader_unavailable" | "read_unavailable" | "binding_unavailable" }
  | { status: "not_increased"; reason: "balance_not_increased" };

export interface PostExecutionBalanceVerifyOptions {
  maxAttempts?: number;
  delayMs?: number;
  sleep?: (delayMs: number) => Promise<void>;
}

export type PostExecutionSourceBalanceVerifyOptions = PostExecutionBalanceVerifyOptions;
export type PostExecutionDestinationBalanceVerifyOptions = PostExecutionBalanceVerifyOptions;

const evmAddressPattern = /^0x[a-fA-F0-9]{40}$/u;
const maxVerificationAttempts = 10;
const maxVerificationDelayMs = 60_000;

export function postExecutionSourceBalanceCheck(
  step: SweepStep,
): PostExecutionSourceBalanceCheck | undefined {
  if (step.type !== "swap" && step.type !== "bridge") {
    return undefined;
  }
  return {
    chainId: step.balance.chainId,
    token: step.balance.token,
    beforeBalanceRaw: step.balance.balanceRaw.toString(),
    sellAmountRaw: step.quote.sellAmountRaw.toString(),
  };
}

export function isPostExecutionSourceBalanceCheck(
  value: unknown,
): value is PostExecutionSourceBalanceCheck {
  if (!isPlainObject(value)) {
    return false;
  }
  const beforeBalanceRaw = parseUint256DecimalString(value["beforeBalanceRaw"]);
  const sellAmountRaw = parseUint256DecimalString(value["sellAmountRaw"]);
  return Number.isSafeInteger(value["chainId"]) &&
    (value["chainId"] as number) > 0 &&
    typeof value["token"] === "string" &&
    evmAddressPattern.test(value["token"]) &&
    beforeBalanceRaw !== undefined &&
    sellAmountRaw !== undefined &&
    beforeBalanceRaw > 0n &&
    sellAmountRaw > 0n &&
    sellAmountRaw <= beforeBalanceRaw;
}

export function samePostExecutionSourceBalanceCheck(
  left: PostExecutionSourceBalanceCheck | undefined,
  right: PostExecutionSourceBalanceCheck | undefined,
): boolean {
  if (left === undefined || right === undefined) {
    return left === right;
  }
  return left.chainId === right.chainId &&
    left.token === right.token &&
    left.beforeBalanceRaw === right.beforeBalanceRaw &&
    left.sellAmountRaw === right.sellAmountRaw;
}

export function postExecutionDestinationChainId(step: SweepStep): number | undefined {
  if (step.quote.buyToken !== "native" || step.type === "swap") {
    return undefined;
  }
  return step.destinationChainId !== step.sourceChainId
    ? step.destinationChainId
    : undefined;
}

export async function capturePostExecutionDestinationBalance(input: {
  account: HexAddress;
  step: SweepStep;
  reader?: PostExecutionNativeBalanceReader;
}): Promise<PostExecutionDestinationBalanceCapture> {
  if (!evmAddressPattern.test(input.account)) {
    throw new SweepDustError("Post-execution destination account binding is invalid", "INVARIANT_FAILED", {
      field: "postExecutionDestinationBalanceCheck",
    });
  }
  const chainId = postExecutionDestinationChainId(input.step);
  if (chainId === undefined) {
    return { status: "not_applicable" };
  }
  if (!input.reader?.scanNativeBalances) {
    return { status: "unavailable", reason: "reader_unavailable" };
  }
  const beforeBalanceRaw = await readNativeBalanceRaw(input.reader, input.account, chainId);
  return beforeBalanceRaw === undefined
    ? { status: "unavailable", reason: "read_unavailable" }
    : {
        status: "captured",
        check: {
          chainId,
          beforeBalanceRaw: beforeBalanceRaw.toString(),
          minimumIncreaseRaw: input.step.quote.minBuyAmountRaw.toString(),
        },
      };
}

export function isPostExecutionDestinationBalanceCheck(
  value: unknown,
): value is PostExecutionDestinationBalanceCheck {
  if (!isPlainObject(value)) {
    return false;
  }
  const minimumIncreaseRaw = value["minimumIncreaseRaw"] === undefined
    ? undefined
    : parseUint256DecimalString(value["minimumIncreaseRaw"]);
  return Number.isSafeInteger(value["chainId"]) &&
    (value["chainId"] as number) > 0 &&
    parseUint256DecimalString(value["beforeBalanceRaw"]) !== undefined &&
    (value["minimumIncreaseRaw"] === undefined || (minimumIncreaseRaw !== undefined && minimumIncreaseRaw > 0n));
}

export function samePostExecutionDestinationBalanceCheck(
  left: PostExecutionDestinationBalanceCheck | undefined,
  right: PostExecutionDestinationBalanceCheck | undefined,
): boolean {
  if (left === undefined || right === undefined) {
    return left === right;
  }
  return left.chainId === right.chainId &&
    left.beforeBalanceRaw === right.beforeBalanceRaw &&
    left.minimumIncreaseRaw === right.minimumIncreaseRaw;
}

export async function verifyPostExecutionSourceBalance(input: {
  account: HexAddress;
  check: PostExecutionSourceBalanceCheck;
  reader?: PostExecutionTokenBalanceReader;
  options?: PostExecutionSourceBalanceVerifyOptions;
}): Promise<PostExecutionSourceBalanceVerification> {
  if (!evmAddressPattern.test(input.account) || !isPostExecutionSourceBalanceCheck(input.check)) {
    throw new SweepDustError("Post-execution source balance binding is invalid", "INVARIANT_FAILED", {
      field: "postExecutionSourceBalanceCheck",
    });
  }
  const reader = input.reader;
  if (!reader?.tokenBalanceRaw) {
    return { status: "unavailable", reason: "reader_unavailable" };
  }
  const beforeBalanceRaw = parseUint256DecimalString(input.check.beforeBalanceRaw)!;
  const sellAmountRaw = parseUint256DecimalString(input.check.sellAmountRaw)!;
  const maximumExpectedBalanceRaw = beforeBalanceRaw - sellAmountRaw;
  const maxAttempts = boundedInteger(input.options?.maxAttempts, 1, maxVerificationAttempts, 1);
  const delayMs = boundedInteger(input.options?.delayMs, 0, maxVerificationDelayMs, 0);
  let observedValidBalance = false;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const currentBalanceRaw = await reader.tokenBalanceRaw({
        account: input.account,
        chainId: input.check.chainId,
        token: input.check.token,
      });
      if (currentBalanceRaw !== undefined && isUint256Amount(currentBalanceRaw)) {
        observedValidBalance = true;
        if (currentBalanceRaw <= maximumExpectedBalanceRaw) {
          return { status: "verified" };
        }
      }
    } catch {
      // A later bounded read may observe delayed RPC/indexer state.
    }
    if (attempt < maxAttempts && delayMs > 0) {
      await (input.options?.sleep ?? sleep)(delayMs);
    }
  }

  return observedValidBalance
    ? { status: "not_reduced", reason: "balance_not_reduced" }
    : { status: "unavailable", reason: "read_unavailable" };
}

export async function verifyPostExecutionDestinationBalance(input: {
  account: HexAddress;
  check: PostExecutionDestinationBalanceCheck;
  reader?: PostExecutionNativeBalanceReader;
  options?: PostExecutionDestinationBalanceVerifyOptions;
}): Promise<PostExecutionDestinationBalanceVerification> {
  if (!evmAddressPattern.test(input.account) || !isPostExecutionDestinationBalanceCheck(input.check)) {
    throw new SweepDustError("Post-execution destination balance binding is invalid", "INVARIANT_FAILED", {
      field: "postExecutionDestinationBalanceCheck",
    });
  }
  const beforeBalanceRaw = parseUint256DecimalString(input.check.beforeBalanceRaw)!;
  const minimumIncreaseRaw = parseUint256DecimalString(input.check.minimumIncreaseRaw);
  if (minimumIncreaseRaw === undefined || minimumIncreaseRaw <= 0n) {
    return { status: "unavailable", reason: "binding_unavailable" };
  }
  const reader = input.reader;
  if (!reader?.scanNativeBalances) {
    return { status: "unavailable", reason: "reader_unavailable" };
  }
  const maxAttempts = boundedInteger(input.options?.maxAttempts, 1, maxVerificationAttempts, 1);
  const delayMs = boundedInteger(input.options?.delayMs, 0, maxVerificationDelayMs, 0);
  let observedValidBalance = false;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const currentBalanceRaw = await readNativeBalanceRaw(reader, input.account, input.check.chainId);
    if (currentBalanceRaw !== undefined) {
      observedValidBalance = true;
      if (currentBalanceRaw >= beforeBalanceRaw && currentBalanceRaw - beforeBalanceRaw >= minimumIncreaseRaw) {
        return { status: "verified" };
      }
    }
    if (attempt < maxAttempts && delayMs > 0) {
      await (input.options?.sleep ?? sleep)(delayMs);
    }
  }

  return observedValidBalance
    ? { status: "not_increased", reason: "balance_not_increased" }
    : { status: "unavailable", reason: "read_unavailable" };
}

async function readNativeBalanceRaw(
  reader: PostExecutionNativeBalanceReader,
  account: HexAddress,
  chainId: number,
): Promise<bigint | undefined> {
  try {
    const balances = await reader.scanNativeBalances!(account, [chainId]);
    const matches = balances.filter((balance) => balance.chainId === chainId);
    if (matches.length !== 1) {
      return undefined;
    }
    return parseUint256DecimalString(matches[0]?.amountRaw);
  } catch {
    return undefined;
  }
}

function boundedInteger(
  value: number | undefined,
  minimum: number,
  maximum: number,
  fallback: number,
): number {
  return Number.isSafeInteger(value) && value !== undefined
    ? Math.max(minimum, Math.min(maximum, value))
    : fallback;
}

function sleep(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
