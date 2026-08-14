import { MAX_DUST_USD_PER_TOKEN } from "../config/sweepSafetyLimits.js";

export const SWEEP_HTTP_USD_SAFETY_CEILINGS = {
  minDustUsdPerToken: "100",
  maxDustUsdPerToken: MAX_DUST_USD_PER_TOKEN,
  maxTotalSweepUsd: "10000",
  maxGasAndFeesUsd: "25",
  nativeGasReserveUsd: "25",
  nativeMinBridgeUsd: "100",
  destinationNativeTargetUsd: "100",
} as const;
