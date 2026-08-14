import { describe, expect, it } from "vitest";

import { SweepDustError } from "../src/domain/errors.js";
import { cancelStaleSweepJob } from "../src/jobs/sweepJobCancellation.js";
import { InMemorySweepJobStore } from "../src/jobs/sweepJobStore.js";
import { InMemoryStatusStore } from "../src/status/statusStore.js";

describe("cancelStaleSweepJob", () => {
  it("cancels a stale queued job with no polling ids and records an audit event", () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const statusStore = new InMemoryStatusStore();
    jobStore.create({
      sweepId: "stale-sweep",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });

    const result = cancelStaleSweepJob({
      sweepId: "stale-sweep",
      jobStore,
      statusStore,
      nowUnixSeconds: 1_421,
    });

    expect(result.job).toMatchObject({
      sweepId: "stale-sweep",
      status: "cancelled",
      errors: ["cancelled_after_stale_no_submission_evidence"],
    });
    expect(result.diagnostics).toMatchObject({
      isTerminal: true,
      recoveryAction: "none",
    });
    expect(statusStore.events("stale-sweep")).toContainEqual(
      expect.objectContaining({
        type: "cancelled",
        userVisibleMessage: expect.stringContaining("cancelled after audit inspection"),
      }),
    );
  });

  it("rejects cancellation before the stale threshold", () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    jobStore.create({
      sweepId: "fresh-sweep",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("fresh-sweep", { status: "running" });

    expectSweepDustCode(() =>
      cancelStaleSweepJob({
        sweepId: "fresh-sweep",
        jobStore,
        statusStore: new InMemoryStatusStore(),
        nowUnixSeconds: 1_100,
      }),
    "STALE_JOB_CANCEL_NOT_ALLOWED");
  });

  it("cancels a stale running job only when no submission evidence exists", () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const statusStore = new InMemoryStatusStore();
    jobStore.create({
      sweepId: "running-sweep",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("running-sweep", { status: "running" });

    const result = cancelStaleSweepJob({
      sweepId: "running-sweep",
      jobStore,
      statusStore,
      nowUnixSeconds: 1_421,
    });

    expect(result.job).toMatchObject({
      status: "cancelled",
      errors: ["cancelled_after_stale_no_submission_evidence"],
    });
  });

  it("refuses stale cancellation while an execution lease is active", () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const ownerToken = "a".repeat(43);
    jobStore.create({
      sweepId: "actively-leased-sweep",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    expect(jobStore.acquireExecutionLease?.({
      sweepId: "actively-leased-sweep",
      ownerToken,
      nowUnixSeconds: 1_420,
      ttlSeconds: 30,
    })).toBe(true);

    expectSweepDustCode(() => cancelStaleSweepJob({
      sweepId: "actively-leased-sweep",
      jobStore,
      statusStore: new InMemoryStatusStore(),
      nowUnixSeconds: 1_421,
    }), "STALE_JOB_CANCEL_NOT_ALLOWED");
    expect(jobStore.get("actively-leased-sweep")?.status).toBe("queued");

    expect(cancelStaleSweepJob({
      sweepId: "actively-leased-sweep",
      jobStore,
      statusStore: new InMemoryStatusStore(),
      nowUnixSeconds: 1_450,
    }).job.status).toBe("cancelled");
    expect(jobStore.updateWithExecutionLease?.({
      sweepId: "actively-leased-sweep",
      ownerToken,
      nowUnixSeconds: 1_450,
      ttlSeconds: 30,
    }, { status: "running" })).toBeUndefined();
    expect(jobStore.acquireExecutionLease?.({
      sweepId: "actively-leased-sweep",
      ownerToken: "b".repeat(43),
      nowUnixSeconds: 1_450,
      ttlSeconds: 30,
    })).toBe(false);
  });

  it("rejects cancellation after a durable before-submit checkpoint", () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    jobStore.create({
      sweepId: "submitted-state-uncertain",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("submitted-state-uncertain", {
      status: "running",
      quoteIds: ["quote-1"],
      executionAttempts: [{
        quoteId: "quote-1",
        executionGroupChainId: 59144,
        executionGroupStepCount: 1,
      }],
    });

    expectSweepDustCode(() =>
      cancelStaleSweepJob({
        sweepId: "submitted-state-uncertain",
        jobStore,
        statusStore: new InMemoryStatusStore(),
        nowUnixSeconds: 1_421,
      }),
    "STALE_JOB_CANCEL_NOT_ALLOWED");
  });

  it("rejects cancellation when polling ids exist", () => {
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    jobStore.create({
      sweepId: "recoverable-sweep",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("recoverable-sweep", {
      status: "awaiting_mfa",
      pollingIds: ["poll-1"],
    });

    expectSweepDustCode(() =>
      cancelStaleSweepJob({
        sweepId: "recoverable-sweep",
        jobStore,
        statusStore: new InMemoryStatusStore(),
        nowUnixSeconds: 1_421,
      }),
    "STALE_JOB_CANCEL_NOT_ALLOWED");
  });

  it("fails closed when submission evidence appears between inspection and cancellation", () => {
    class RacingStore extends InMemorySweepJobStore {
      override cancelIfUnchangedAndUnsubmitted(
        sweepId: string,
        input: Parameters<InMemorySweepJobStore["cancelIfUnchangedAndUnsubmitted"]>[1],
      ) {
        this.update(sweepId, {
          status: "running",
          quoteIds: ["quote-raced"],
          executionAttempts: [{
            quoteId: "quote-raced",
            executionGroupChainId: 59144,
            executionGroupStepCount: 1,
          }],
        });
        return super.cancelIfUnchangedAndUnsubmitted(sweepId, input);
      }
    }
    const jobStore = new RacingStore(() => 1_000);
    const statusStore = new InMemoryStatusStore();
    jobStore.create({
      sweepId: "racing-sweep",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });

    expectSweepDustCode(() => cancelStaleSweepJob({
      sweepId: "racing-sweep",
      jobStore,
      statusStore,
      nowUnixSeconds: 1_421,
    }), "STALE_JOB_CANCEL_NOT_ALLOWED");
    expect(jobStore.get("racing-sweep")).toMatchObject({
      status: "running",
      quoteIds: ["quote-raced"],
    });
    expect(statusStore.events("racing-sweep")).toEqual([]);
  });
});

function expectSweepDustCode(received: () => unknown, expectedCode: string): void {
  try {
    received();
  } catch (error) {
    expect(error).toBeInstanceOf(SweepDustError);
    expect((error as SweepDustError).code).toBe(expectedCode);
    return;
  }
  throw new Error(`Expected SweepDustError code ${expectedCode}`);
}
