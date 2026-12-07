import type { CliOptions } from "./cliArgs.js";
import type { SweepPipelineSettings } from "../service/sweepPipeline.js";

export function cliPipelineSettings(options: CliOptions): SweepPipelineSettings {
  return {
    sweepMode: options.sweepMode,
    sourceChainIds: options.sourceChainIds,
    ...(options.destinationChainId !== undefined ? { destinationChainId: options.destinationChainId } : {}),
    ...(options.destinationToken !== undefined ? { destinationToken: options.destinationToken } : {}),
    ...(options.destinationSymbol !== undefined ? { destinationSymbol: options.destinationSymbol } : {}),
    minDustUsdPerToken: options.minDustUsdPerToken,
    maxDustUsdPerToken: options.maxDustUsdPerToken,
    minNetProfitUsd: options.minNetProfitUsd,
    maxTotalSweepUsd: options.maxTotalSweepUsd,
    maxGasAndFeesUsd: options.maxGasAndFeesUsd,
    maxTotalFeesUsd: options.maxTotalFeesUsd,
    allowUneconomicSwaps: options.allowUneconomicSwaps,
    nativeGasReserveUsd: options.nativeGasReserveUsd,
    nativeMinBridgeUsd: options.nativeMinBridgeUsd,
    destinationNativeTargetUsd: options.destinationNativeTargetUsd,
    nativeSweepPercent: options.nativeSweepPercent,
    slippagePercent: options.slippagePercent,
    maxSlippagePercent: options.maxSlippagePercent,
    quoteStrategy: [...options.quoteStrategy],
    riskMode: options.riskMode,
    includeTokens: options.includeTokens,
    ignoreTokens: options.ignoreTokens,
  };
}
