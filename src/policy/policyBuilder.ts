import { compareDecimalStrings } from "../planner/profitability.js";
import type {
  DustBalance,
  NormalizedUserSweepRequest,
  SweepPolicy,
  TokenPermission,
} from "../domain/types.js";
import { SweepDustError } from "../domain/errors.js";

export function buildPolicy(
  request: NormalizedUserSweepRequest,
  balances: DustBalance[],
  nowUnixSeconds: number,
): SweepPolicy {
  const minDustUsdPerToken = request.minDustUsdPerToken ?? "0";
  if (request.sweepMode !== "single-destination" && request.sweepMode !== "per-chain-native") {
    throw new SweepDustError("sweepMode is required before building a sweep policy", "INVARIANT_FAILED", {
      field: "sweepMode",
    });
  }
  const tokenPermissions = balances
    .filter(
      (balance) =>
        balance.isDust &&
        balance.executionEvidenceState !== "unverified" &&
        balance.balanceRaw > 0n &&
        compareDecimalStrings(balance.usdValue, minDustUsdPerToken) >= 0 &&
        compareDecimalStrings(balance.usdValue, request.maxDustUsdPerToken) <= 0,
    )
    .map(toTokenPermission);

  const common = {
    userAccount: request.userAccount,
    recipient: request.userAccount,
    sourceChainIds: [...request.sourceChainIds],
    tokenPermissions,
    routerPermissions: [],
    bridgePermissions: [],
    maxTotalSweepUsd: request.maxTotalSweepUsd,
    maxGasAndFeesUsd: request.maxGasAndFeesUsd,
    ...(request.maxTotalFeesUsd !== undefined ? { maxTotalFeesUsd: request.maxTotalFeesUsd } : {}),
    minNetProfitUsd: request.minNetProfitUsd,
    allowUneconomicSwaps: request.allowUneconomicSwaps === true,
    quoteStrategy: [...(request.quoteStrategy ?? [])],
    expiry: {
      validAfterUnixSeconds: nowUnixSeconds,
      validUntilUnixSeconds: request.expiryUnixSeconds,
      maxExecutions: 1,
    },
  };
  if (request.sweepMode === "per-chain-native") {
    return {
      ...common,
      sweepMode: "per-chain-native",
      nativeGasFundingChainIds: Array.from(new Set([
        ...request.sourceChainIds,
        ...(request.nativeGasFundingChainIds ?? []),
      ])),
    };
  }
  return {
    ...common,
    sweepMode: "single-destination",
    nativeGasFundingChainIds: Array.from(new Set([
      request.destinationChainId,
      ...request.sourceChainIds,
      ...(request.nativeGasFundingChainIds ?? []),
    ])),
    destinationChainId: request.destinationChainId,
    destinationAsset: request.destinationAsset,
    destinationSymbol: request.destinationSymbol,
  };
}

function toTokenPermission(balance: DustBalance): TokenPermission {
  return {
    chainId: balance.chainId,
    token: balance.token,
    symbol: balance.symbol,
    decimals: balance.decimals,
    maxAmountRaw: balance.balanceRaw,
    maxUsdValue: balance.usdValue,
  };
}
