import { SweepDustError } from "../domain/errors.js";
import { describeSweepJob, type SweepJobDiagnostics } from "./jobDiagnostics.js";
import { hasSweepJobSubmissionEvidence, type SweepJob, type SweepJobStore } from "./sweepJobStore.js";
import type { StatusStore } from "../status/statusStore.js";

export interface CancelStaleSweepJobInput {
  sweepId: string;
  jobStore: SweepJobStore;
  statusStore: StatusStore;
  nowUnixSeconds?: number;
  reason?: string;
}

export interface CancelStaleSweepJobResult {
  job: SweepJob;
  diagnostics: SweepJobDiagnostics;
  cancelled: true;
}

const staleSeconds = 300;

export function cancelStaleSweepJob(
  input: CancelStaleSweepJobInput,
): CancelStaleSweepJobResult {
  const now = input.nowUnixSeconds ?? currentUnixSeconds();
  const job = requireJob(input.jobStore, input.sweepId);
  const diagnostics = describeSweepJob(job, now);

  if (!isCancelableStaleJob(job, diagnostics)) {
    throw new SweepDustError(
      "Sweep job cannot be cancelled by stale-job unblock rules",
      "STALE_JOB_CANCEL_NOT_ALLOWED",
      { diagnostics },
    );
  }

  const cancelled = input.jobStore.cancelIfUnchangedAndUnsubmitted?.(input.sweepId, {
    expectedStatus: job.status as "queued" | "running",
    expectedUpdatedAtUnixSeconds: job.updatedAtUnixSeconds,
    nowUnixSeconds: now,
    errorCode: "cancelled_after_stale_no_submission_evidence",
  });
  if (!cancelled) {
    throw new SweepDustError(
      "Sweep job changed while stale cancellation was being applied",
      "STALE_JOB_CANCEL_NOT_ALLOWED",
      { diagnostics: describeSweepJob(requireJob(input.jobStore, input.sweepId), now) },
    );
  }
  input.statusStore.addEvent(
    input.sweepId,
    "cancelled",
    "Local stale sweep job cancelled after audit inspection. No external wallet request was cancelled.",
    {
      reason: input.reason ?? "operator_unblocked_stale_job",
      previousStatus: job.status,
      ageSeconds: diagnostics.ageSeconds,
      secondsSinceUpdate: diagnostics.secondsSinceUpdate,
      quoteIds: job.quoteIds,
      pollingIds: job.pollingIds,
    },
  );

  return {
    job: cancelled,
    diagnostics: describeSweepJob(cancelled, now),
    cancelled: true,
  };
}

function isCancelableStaleJob(job: SweepJob, diagnostics: SweepJobDiagnostics): boolean {
  return (
    (job.status === "queued" || job.status === "running") &&
    !hasSweepJobSubmissionEvidence(job) &&
    diagnostics.ageSeconds > staleSeconds &&
    diagnostics.secondsSinceUpdate > staleSeconds
  );
}

function requireJob(jobStore: SweepJobStore, sweepId: string): SweepJob {
  const job = jobStore.get(sweepId);
  if (!job) {
    throw new SweepDustError(`Sweep job ${sweepId} does not exist`, "INVARIANT_FAILED", {
      sweepId,
    });
  }
  return job;
}

function currentUnixSeconds(): number {
  return Math.floor(Date.now() / 1_000);
}
