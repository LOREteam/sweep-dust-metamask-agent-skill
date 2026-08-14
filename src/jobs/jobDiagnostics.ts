import type { SweepJob, SweepJobStatus } from "./sweepJobStore.js";

export type SweepJobRecoveryAction =
  | "none"
  | "wait"
  | "approve_mfa"
  | "inspect_audit";

export interface SweepJobDiagnostics {
  sweepId: string;
  status: SweepJobStatus;
  isActive: boolean;
  isTerminal: boolean;
  ageSeconds: number;
  secondsSinceUpdate: number;
  needsAttention: boolean;
  recoveryAction: SweepJobRecoveryAction;
  recoveryHint: string;
  taskActiveHere?: boolean;
  beforeSubmitCheckpointCount: number;
  submittedCheckpointCount: number;
  legacyCheckpointCount: number;
  hasAmbiguousSubmissionCheckpoint: boolean;
  quoteIds: string[];
  pollingIds: string[];
  errors: string[];
}

export interface PublicSweepJobDiagnostics
  extends Omit<SweepJobDiagnostics, "quoteIds" | "pollingIds" | "errors"> {
  quoteIdCount: number;
  pollingIdCount: number;
  errorCount: number;
  executionFailureCategory?: string;
  hasQuoteIds: boolean;
  hasPollingIds: boolean;
}

const staleActiveJobSeconds = 300;

export function describeSweepJob(
  job: SweepJob,
  nowUnixSeconds: number,
  options: { taskActiveHere?: boolean } = {},
): SweepJobDiagnostics {
  const ageSeconds = Math.max(0, nowUnixSeconds - job.createdAtUnixSeconds);
  const secondsSinceUpdate = Math.max(0, nowUnixSeconds - job.updatedAtUnixSeconds);
  const isTerminal = isTerminalStatus(job.status);
  const isActive = !isTerminal;
  const attempts = job.executionAttempts ?? [];
  const beforeSubmitCheckpointCount = attempts.filter((attempt) => attempt.phase === "before_submit").length;
  const submittedCheckpointCount = attempts.filter((attempt) => attempt.phase === "submitted").length;
  const legacyCheckpointCount = attempts.filter((attempt) => attempt.phase === undefined).length;
  const hasAmbiguousSubmissionCheckpoint = attempts.some(
    (attempt) => attempt.phase === "before_submit" || (attempt.phase === undefined && attempt.pollingId === undefined),
  );
  const base = {
    sweepId: job.sweepId,
    status: job.status,
    isActive,
    isTerminal,
    ageSeconds,
    secondsSinceUpdate,
    beforeSubmitCheckpointCount,
    submittedCheckpointCount,
    legacyCheckpointCount,
    hasAmbiguousSubmissionCheckpoint,
    quoteIds: [...job.quoteIds],
    pollingIds: [...job.pollingIds],
    errors: [...job.errors],
    ...(options.taskActiveHere !== undefined ? { taskActiveHere: options.taskActiveHere } : {}),
  };

  if (isTerminal && job.errors.includes("native_gas_top_up_not_ready")) {
    return {
      ...base,
      needsAttention: true,
      recoveryAction: "inspect_audit",
      recoveryHint:
        "Native gas top-up was submitted, but the target-chain reserve was not visible yet. Inspect the audit log, wait for the bridged native gas to arrive, rerun Preview, then start a new sweep job.",
    };
  }

  if (isTerminal) {
    return {
      ...base,
      needsAttention: false,
      recoveryAction: "none",
      recoveryHint: "This job is in a terminal state.",
    };
  }

  if (options.taskActiveHere === false) {
    if (job.status === "awaiting_mfa") {
      return {
        ...base,
        needsAttention: true,
        recoveryAction: "approve_mfa",
        recoveryHint:
          "No worker for this job is active in the current backend process. Approve the pending request if still required, then run status recovery; never resubmit it as a new operation.",
      };
    }
    return {
      ...base,
      needsAttention: true,
      recoveryAction: "inspect_audit",
      recoveryHint: hasAmbiguousSubmissionCheckpoint || job.quoteIds.length > 0 || job.pollingIds.length > 0
        ? "No worker for this active job is running in the current backend process. Run status-only recovery with the persisted handles and inspect the audit log; never resubmit until a terminal outcome is proven."
        : "No worker for this queued job is running in the current backend process. Inspect the audit log and use the explicit safe-cancellation flow if no submission evidence exists.",
    };
  }

  if (job.status === "awaiting_mfa") {
    return {
      ...base,
      needsAttention: true,
      recoveryAction: "approve_mfa",
      recoveryHint: secondsSinceUpdate > staleActiveJobSeconds
        ? staleAwaitingMfaHint()
        : "Approve the pending MetaMask Guard Mode request. You can reopen the browser later, but keep the local backend, MM_HOME/MM_CLI_PATH profile, and Agent Wallet session running so polling and recovery can continue.",
    };
  }

  if (
    job.status === "running" &&
    job.pollingIds.length > 0 &&
    secondsSinceUpdate > staleActiveJobSeconds
  ) {
    return {
      ...base,
      needsAttention: true,
      recoveryAction: "wait",
      recoveryHint: staleRunningWithPollingIdHint(),
    };
  }

  if (
    (job.status === "running" || job.status === "queued") &&
    job.pollingIds.length === 0 &&
    secondsSinceUpdate > staleActiveJobSeconds
  ) {
    return {
      ...base,
      needsAttention: true,
      recoveryAction: "inspect_audit",
      recoveryHint: staleNoPollingIdHint(job.status, hasAmbiguousSubmissionCheckpoint),
    };
  }

  return {
    ...base,
    needsAttention: false,
    recoveryAction: "wait",
    recoveryHint: "This job is active. Keep polling until it reaches a terminal state.",
  };
}

export function publicSweepJobDiagnostics(
  diagnostics: SweepJobDiagnostics,
): PublicSweepJobDiagnostics {
  const { quoteIds, pollingIds, errors, ...safeDiagnostics } = diagnostics;
  return {
    ...safeDiagnostics,
    recoveryHint: publicRecoveryHint(diagnostics),
    quoteIdCount: quoteIds.length,
    pollingIdCount: pollingIds.length,
    errorCount: errors.length,
    hasQuoteIds: quoteIds.length > 0,
    hasPollingIds: pollingIds.length > 0,
  };
}

function isTerminalStatus(status: SweepJobStatus): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

function staleAwaitingMfaHint(): string {
  return "This MetaMask Guard Mode approval has been stale for more than 5 minutes. If you already approved it, run recovery to refresh the saved Agent Wallet request status. If you have not approved it yet, approve the pending request or inspect the audit log before retrying.";
}

function staleRunningWithPollingIdHint(): string {
  return "This Agent Wallet request has been pending or broadcasted for more than 5 minutes. Keep the local backend, SQLite state, MM_HOME/MM_CLI_PATH profile, and Agent Wallet session running, then run recovery to refresh the saved Agent Wallet request status before retrying.";
}

function staleNoPollingIdHint(status: SweepJobStatus, hasAmbiguousSubmissionCheckpoint: boolean): string {
  const state = status === "queued" ? "queued" : "running";
  if (hasAmbiguousSubmissionCheckpoint) {
    return `This ${state} job stopped around Agent Wallet submission without a polling id. Its outcome is ambiguous: run recovery to query the saved quote status and inspect the audit log. Never resubmit the same operation from a new Preview until recovery proves a terminal outcome.`;
  }
  return `This ${state} job has been stale for more than 5 minutes without a polling id. Inspect the audit log before retrying. If the browser was closed, reopen it against the same local backend and SQLite state.`;
}

function publicRecoveryHint(diagnostics: SweepJobDiagnostics): string {
  if (diagnostics.isTerminal && diagnostics.errors.includes("native_gas_top_up_not_ready")) {
    return "Native gas top-up was submitted, but the target-chain reserve is not visible yet; wait for the bridged native gas to arrive, run a fresh Preview, then start a new sweep job.";
  }
  if (diagnostics.isTerminal) {
    return "This job is in a terminal state.";
  }
  if (diagnostics.taskActiveHere === false) {
    return diagnostics.status === "awaiting_mfa"
      ? "No worker for this job is active in this app process. Approve the request if needed, then refresh status through recovery; do not resubmit."
      : "No worker for this active job is running in this app process. Use status-only recovery and inspect Advanced diagnostics; do not resubmit until a terminal outcome is proven.";
  }
  if (diagnostics.recoveryAction === "approve_mfa") {
    return diagnostics.secondsSinceUpdate > staleActiveJobSeconds
      ? "This MetaMask Guard Mode approval is stale. If it was already approved, refresh job status; otherwise approve the pending request or inspect Advanced diagnostics before retrying."
      : "Approve the pending MetaMask Guard Mode request. Keep this app open so polling and recovery can continue.";
  }
  if (diagnostics.recoveryAction === "wait" && diagnostics.pollingIds.length > 0) {
    return diagnostics.needsAttention
      ? "This Agent Wallet request is still pending or broadcasted. Keep this app open and refresh job status before retrying."
      : "This job is active. Keep polling until it reaches a terminal state.";
  }
  if (diagnostics.recoveryAction === "inspect_audit" && diagnostics.hasAmbiguousSubmissionCheckpoint) {
    return "This job stopped around Agent Wallet submission without a completion result. Inspect Advanced diagnostics; do not retry until recovery proves a terminal outcome.";
  }
  if (diagnostics.recoveryAction === "inspect_audit") {
    return "This job is stale without a completion result. Inspect Advanced diagnostics before retrying.";
  }
  return "This job is active. Keep polling until it reaches a terminal state.";
}
