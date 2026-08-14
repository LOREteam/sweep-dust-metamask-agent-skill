import { SweepDustError } from "../domain/errors.js";

const defaultPreviewQuoteBudgetMs = 120_000;
const minPreviewQuoteBudgetMs = 10_000;
const maxPreviewQuoteBudgetMs = 300_000;

export function previewQuoteBudgetMsFromEnv(env: NodeJS.ProcessEnv): number {
  const raw = env["SWEEP_DUST_PREVIEW_QUOTE_BUDGET_MS"]?.trim();
  if (raw === undefined || raw === "") {
    return defaultPreviewQuoteBudgetMs;
  }
  if (!/^[1-9][0-9]*$/u.test(raw)) {
    throw invalidPreviewQuoteBudget();
  }
  const parsed = Number(raw);
  if (
    !Number.isSafeInteger(parsed) ||
    parsed < minPreviewQuoteBudgetMs ||
    parsed > maxPreviewQuoteBudgetMs
  ) {
    throw invalidPreviewQuoteBudget();
  }
  return parsed;
}

function invalidPreviewQuoteBudget(): SweepDustError {
  return new SweepDustError(
    "Preview quote time budget must be between 10000 and 300000 milliseconds",
    "INVARIANT_FAILED",
    { field: "SWEEP_DUST_PREVIEW_QUOTE_BUDGET_MS" },
  );
}
