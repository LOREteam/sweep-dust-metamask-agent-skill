import { SweepDustError } from "../domain/errors.js";
import type { StatusStore } from "../status/statusStore.js";
import type {
  SweepJobStore,
  SweepJobTransitionWithAuditInput,
  SweepJobTransitionWithAuditResult,
} from "./sweepJobStore.js";

/**
 * Uses the SQLite unit-of-work when available. Legacy stores retain their
 * historical two-write behavior, but controlled execution requires SQLite.
 */
export function transitionSweepJobWithAudit(
  jobStore: SweepJobStore,
  statusStore: StatusStore,
  input: SweepJobTransitionWithAuditInput,
): SweepJobTransitionWithAuditResult {
  if (jobStore.transitionWithAudit) {
    const result = jobStore.transitionWithAudit(input);
    if (!result) {
      throw new SweepDustError("Sweep job transition lost its execution lease", "INVARIANT_FAILED", {
        stage: "execution_lease_lost",
      });
    }
    return result;
  }
  const job = jobStore.update(input.sweepId, input.patch);
  const event = statusStore.addEvent(
    input.sweepId,
    input.audit.type,
    input.audit.userVisibleMessage,
    input.audit.metadata,
  );
  return { job, event };
}
