import { describe, expect, it } from "vitest";

import { describeSweepJob, publicSweepJobDiagnostics } from "../src/jobs/jobDiagnostics.js";
import type { SweepJob } from "../src/jobs/sweepJobStore.js";

describe("describeSweepJob", () => {
  it("marks awaiting MFA jobs as needing user attention and surfaces polling ids", () => {
    const diagnostics = describeSweepJob(
      job({
        status: "awaiting_mfa",
        pollingIds: ["poll-1"],
        updatedAtUnixSeconds: 1_000,
      }),
      1_120,
    );

    expect(diagnostics).toMatchObject({
      isActive: true,
      isTerminal: false,
      ageSeconds: 120,
      secondsSinceUpdate: 120,
      needsAttention: true,
      recoveryAction: "approve_mfa",
      recoveryHint:
        "Approve the pending MetaMask Guard Mode request. You can reopen the browser later, but keep the local backend, MM_HOME/MM_CLI_PATH profile, and Agent Wallet session running so polling and recovery can continue.",
      pollingIds: ["poll-1"],
    });
  });

  it("adds bounded recovery guidance for stale awaiting MFA jobs", () => {
    const diagnostics = describeSweepJob(
      job({
        status: "awaiting_mfa",
        pollingIds: ["poll-secret"],
        quoteIds: ["quote-secret"],
        updatedAtUnixSeconds: 1_000,
      }),
      1_420,
    );

    expect(diagnostics).toMatchObject({
      isActive: true,
      needsAttention: true,
      recoveryAction: "approve_mfa",
      recoveryHint: expect.stringContaining("stale for more than 5 minutes"),
    });
    expect(diagnostics.recoveryHint).toContain("run recovery to refresh the saved Agent Wallet request status");
    expect(diagnostics.recoveryHint).not.toContain("poll-secret");
    expect(diagnostics.recoveryHint).not.toContain("quote-secret");
  });

  it("marks stale running jobs with polling ids as wallet requests that need status refresh", () => {
    const diagnostics = describeSweepJob(
      job({
        status: "running",
        pollingIds: ["poll-secret"],
        quoteIds: ["quote-secret"],
        updatedAtUnixSeconds: 1_000,
      }),
      1_420,
    );

    expect(diagnostics).toMatchObject({
      isActive: true,
      needsAttention: true,
      recoveryAction: "wait",
      recoveryHint: expect.stringContaining("pending or broadcasted for more than 5 minutes"),
    });
    expect(diagnostics.recoveryHint).toContain("run recovery to refresh the saved Agent Wallet request status");
    expect(diagnostics.recoveryHint).not.toContain("poll-secret");
    expect(diagnostics.recoveryHint).not.toContain("quote-secret");
  });
  it("marks stale running jobs without polling ids as interrupted before wallet request capture", () => {
    const diagnostics = describeSweepJob(
      job({
        status: "running",
        pollingIds: [],
        updatedAtUnixSeconds: 1_000,
      }),
      1_420,
    );

    expect(diagnostics).toMatchObject({
      isActive: true,
      needsAttention: true,
      recoveryAction: "inspect_audit",
      recoveryHint:
        "This running job has been stale for more than 5 minutes without a polling id. Inspect the audit log before retrying. If the browser was closed, reopen it against the same local backend and SQLite state.",
    });
  });

  it("marks a stale before-submit checkpoint as an ambiguous submission that must not be retried", () => {
    const diagnostics = describeSweepJob(
      job({
        status: "running",
        quoteIds: ["quote-1"],
        executionAttempts: [{
          quoteId: "quote-1",
          phase: "before_submit",
          quoteExpiresAtUnixSeconds: 2_000,
          executionGroupChainId: 8453,
          executionGroupStepCount: 1,
        }],
        updatedAtUnixSeconds: 1_000,
      }),
      1_301,
    );

    expect(diagnostics).toMatchObject({
      recoveryAction: "inspect_audit",
      beforeSubmitCheckpointCount: 1,
      submittedCheckpointCount: 0,
      legacyCheckpointCount: 0,
      hasAmbiguousSubmissionCheckpoint: true,
    });
    expect(diagnostics.recoveryHint).toContain("Never resubmit the same operation");
  });

  it("describes stale queued jobs without calling them running", () => {
    const diagnostics = describeSweepJob(
      job({
        status: "queued",
        pollingIds: [],
        updatedAtUnixSeconds: 1_000,
      }),
      1_420,
    );

    expect(diagnostics).toMatchObject({
      isActive: true,
      needsAttention: true,
      recoveryAction: "inspect_audit",
      recoveryHint:
        "This queued job has been stale for more than 5 minutes without a polling id. Inspect the audit log before retrying. If the browser was closed, reopen it against the same local backend and SQLite state.",
    });
  });

  it("does not request attention for terminal jobs", () => {
    const diagnostics = describeSweepJob(
      job({
        status: "completed",
        updatedAtUnixSeconds: 1_000,
      }),
      1_500,
    );

    expect(diagnostics).toMatchObject({
      isActive: false,
      isTerminal: true,
      needsAttention: false,
      recoveryAction: "none",
    });
  });

  it("marks failed native gas top-up readiness jobs as requiring audit before retry", () => {
    const diagnostics = describeSweepJob(
      job({
        status: "failed",
        errors: ["native_gas_top_up_not_ready"],
        updatedAtUnixSeconds: 1_100,
      }),
      1_500,
    );

    expect(diagnostics).toMatchObject({
      isActive: false,
      isTerminal: true,
      needsAttention: true,
      recoveryAction: "inspect_audit",
      recoveryHint:
        "Native gas top-up was submitted, but the target-chain reserve was not visible yet. Inspect the audit log, wait for the bridged native gas to arrive, rerun Preview, then start a new sweep job.",
      errors: ["native_gas_top_up_not_ready"],
    });
  });

  it("redacts technical recovery internals from public diagnostics", () => {
    const diagnostics = describeSweepJob(
      job({
        status: "awaiting_mfa",
        pollingIds: ["poll-secret"],
        quoteIds: ["quote-secret"],
        errors: ["provider-secret-error"],
        updatedAtUnixSeconds: 1_000,
      }),
      1_120,
    );

    const publicDiagnostics = publicSweepJobDiagnostics(diagnostics);
    const serialized = JSON.stringify(publicDiagnostics);

    expect(publicDiagnostics).toMatchObject({
      recoveryAction: "approve_mfa",
      recoveryHint:
        "Approve the pending MetaMask Guard Mode request. Keep this app open so polling and recovery can continue.",
      quoteIdCount: 1,
      pollingIdCount: 1,
      errorCount: 1,
      hasQuoteIds: true,
      hasPollingIds: true,
    });
    expect(publicDiagnostics).not.toHaveProperty("quoteIds");
    expect(publicDiagnostics).not.toHaveProperty("pollingIds");
    expect(publicDiagnostics).not.toHaveProperty("errors");
    expect(serialized).not.toContain("MM_HOME");
    expect(serialized).not.toContain("MM_CLI_PATH");
    expect(serialized).not.toContain("SQLite");
    expect(serialized).not.toContain("poll-secret");
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("provider-secret-error");
  });

  it("immediately flags a persisted active job when this backend has no local worker", () => {
    const diagnostics = describeSweepJob(
      job({
        status: "running",
        quoteIds: ["quote-secret"],
        pollingIds: ["poll-secret"],
        updatedAtUnixSeconds: 1_000,
      }),
      1_001,
      { taskActiveHere: false },
    );

    const publicDiagnostics = publicSweepJobDiagnostics(diagnostics);
    const serialized = JSON.stringify(publicDiagnostics);

    expect(publicDiagnostics).toMatchObject({
      taskActiveHere: false,
      secondsSinceUpdate: 1,
      needsAttention: true,
      recoveryAction: "inspect_audit",
      recoveryHint: expect.stringContaining("status-only recovery"),
      quoteIdCount: 1,
      pollingIdCount: 1,
    });
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("poll-secret");
    expect(publicDiagnostics.recoveryHint).toContain("do not resubmit");
  });

  it("distinguishes an active local worker and a restarted awaiting-MFA job", () => {
    const activeHere = describeSweepJob(
      job({ status: "running", pollingIds: ["poll-secret"] }),
      1_001,
      { taskActiveHere: true },
    );
    const restartedAwaitingMfa = describeSweepJob(
      job({ status: "awaiting_mfa", pollingIds: ["poll-secret"] }),
      1_001,
      { taskActiveHere: false },
    );

    expect(activeHere).toMatchObject({
      taskActiveHere: true,
      needsAttention: false,
      recoveryAction: "wait",
    });
    expect(restartedAwaitingMfa).toMatchObject({
      taskActiveHere: false,
      needsAttention: true,
      recoveryAction: "approve_mfa",
      recoveryHint: expect.stringContaining("never resubmit"),
    });
  });

  it("keeps ambiguous public recovery guidance terminal-safe without storage internals", () => {
    const diagnostics = describeSweepJob(
      job({
        status: "running",
        quoteIds: ["quote-secret"],
        executionAttempts: [{
          quoteId: "quote-secret",
          phase: "before_submit",
          quoteExpiresAtUnixSeconds: 2_000,
          executionGroupChainId: 8453,
          executionGroupStepCount: 1,
        }],
        updatedAtUnixSeconds: 1_000,
      }),
      1_420,
    );

    const publicDiagnostics = publicSweepJobDiagnostics(diagnostics);
    const serialized = JSON.stringify(publicDiagnostics);

    expect(publicDiagnostics).toMatchObject({
      recoveryAction: "inspect_audit",
      recoveryHint:
        "This job stopped around Agent Wallet submission without a completion result. Inspect Advanced diagnostics; do not retry until recovery proves a terminal outcome.",
      quoteIdCount: 1,
      pollingIdCount: 0,
    });
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("polling id");
    expect(serialized).not.toContain("SQLite");
  });
});

function job(overrides: Partial<SweepJob>): SweepJob {
  return {
    sweepId: "sweep-1",
    mode: "execute",
    status: "queued",
    userAccount: "pending",
    sourceChainIds: [59144],
    destinationChainId: 59144,
    destinationSymbol: "ETH",
    transactionHashes: [],
    quoteIds: [],
    pollingIds: [],
    errors: [],
    createdAtUnixSeconds: 1_000,
    updatedAtUnixSeconds: 1_000,
    ...overrides,
  };
}
