import { buildSkillInventoryParitySummary } from "../skills/sweepDustSkill.js";
import type { SweepPipelineResult, SweepPipelineSettings } from "../service/sweepPipeline.js";

export interface CliInventoryParityReportInput {
  result: SweepPipelineResult;
  settings: SweepPipelineSettings;
}

export function buildCliInventoryParityReport(
  input: CliInventoryParityReportInput,
): Record<string, unknown> {
  const base = {
    mode: "inventory-parity",
    execute: false,
    sourceChainIds: input.settings.sourceChainIds,
    destinationChainId: input.settings.destinationChainId,
    destinationSymbol: input.settings.destinationSymbol,
  };

  if (!input.result.inventoryStats) {
    return {
      ...base,
      inventoryStatsAvailable: false,
      previewBalanceCount: input.result.balances.length,
      previewExecutableStepCount: input.result.preview.steps.length,
      previewBlockedCount: input.result.preview.skipped.length,
      redacted: true,
    };
  }

  return {
    ...base,
    inventoryStatsAvailable: true,
    inventoryParity: buildSkillInventoryParitySummary({
      ...input.result.inventoryStats,
      result: input.result,
    }),
  };
}
