import { randomBytes } from "node:crypto";

import { SweepDustError } from "../domain/errors.js";
import type { StatusStore } from "../status/statusStore.js";
import { isTerminalSweepJobStatus, type SweepJobStore } from "./sweepJobStore.js";

type LeasePurpose = "execution" | "recovery";
type Clock = () => number;

export interface SweepJobExecutionLease {
  jobStore: SweepJobStore;
  bindAgentWallet<T extends object>(agentWallet: T): T;
  bindStatusStore(statusStore: StatusStore): StatusStore;
  assertOwned(): void;
  startHeartbeat(): () => void;
  release(): void;
}

export interface AcquireSweepJobExecutionLeaseInput {
  jobStore: SweepJobStore;
  sweepId: string;
  purpose: LeasePurpose;
  currentUnixSeconds?: Clock;
}

export const sweepJobExecutionLeaseTtlSeconds = 30;
const sweepJobExecutionLeaseHeartbeatMilliseconds = 10_000;
let observedExecutionLeaseLossCount = 0;

export function sweepJobExecutionLeaseLossCount(): number {
  return observedExecutionLeaseLossCount;
}

export function acquireSweepJobExecutionLease(
  input: AcquireSweepJobExecutionLeaseInput,
): SweepJobExecutionLease {
  const acquire = input.jobStore.acquireExecutionLease?.bind(input.jobStore);
  const renew = input.jobStore.renewExecutionLease?.bind(input.jobStore);
  const release = input.jobStore.releaseExecutionLease?.bind(input.jobStore);
  const updateWithExecutionLease = input.jobStore.updateWithExecutionLease?.bind(input.jobStore);
  const transitionWithAudit = input.jobStore.transitionWithAudit?.bind(input.jobStore);
  if (!acquire || !renew || !release || !updateWithExecutionLease) {
    throw new SweepDustError(
      "Sweep job storage does not support durable execution leases",
      "INVARIANT_FAILED",
      { stage: "execution_lease_unsupported" },
    );
  }

  const ownerToken = randomBytes(32).toString("base64url");
  const currentUnixSeconds = input.currentUnixSeconds ?? (() => Math.floor(Date.now() / 1_000));
  const leaseInput = () => ({
    sweepId: input.sweepId,
    ownerToken,
    nowUnixSeconds: readClock(currentUnixSeconds),
    ttlSeconds: sweepJobExecutionLeaseTtlSeconds,
  });
  if (!acquire(leaseInput())) {
    throw new SweepDustError(
      input.purpose === "recovery"
        ? "Cannot recover a sweep while another process owns its execution lease"
        : "Sweep job execution is already active in another process",
      input.purpose === "recovery" ? "RECOVERY_NOT_POSSIBLE" : "ACTIVE_JOB_EXISTS",
      { stage: "execution_lease_active" },
    );
  }

  let released = false;
  let lost = false;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const executionAbortController = new AbortController();

  const markLost = () => {
    if (lost) {
      return;
    }
    lost = true;
    observedExecutionLeaseLossCount = Math.min(
      Number.MAX_SAFE_INTEGER,
      observedExecutionLeaseLossCount + 1,
    );
    executionAbortController.abort();
    stopHeartbeat();
  };

  const stopHeartbeat = () => {
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = undefined;
    }
  };
  const assertOwned = () => {
    if (released || lost || !renew(leaseInput())) {
      markLost();
      throw executionLeaseLost();
    }
  };
  const assertWalletExecutionOwned = () => {
    assertOwned();
    const job = input.jobStore.get(input.sweepId);
    if (!job || isTerminalSweepJobStatus(job.status)) {
      markLost();
      throw executionLeaseLost();
    }
  };
  const assertBoundSweepId = (sweepId: string) => {
    if (sweepId !== input.sweepId) {
      throw new SweepDustError("Execution lease cannot access another sweep job", "INVARIANT_FAILED", {
        stage: "execution_lease_scope",
      });
    }
  };

  const jobStore: SweepJobStore = {
    create: () => {
      throw new SweepDustError("Execution lease cannot create a sweep job", "INVARIANT_FAILED", {
        stage: "execution_lease_scope",
      });
    },
    reserveExecution: () => {
      throw new SweepDustError("Execution lease cannot reserve another sweep job", "INVARIANT_FAILED", {
        stage: "execution_lease_scope",
      });
    },
    update: (sweepId, patch) => {
      assertBoundSweepId(sweepId);
      if (released || lost) {
        throw executionLeaseLost();
      }
      const updated = updateWithExecutionLease(leaseInput(), patch);
      if (!updated) {
        markLost();
        throw executionLeaseLost();
      }
      return updated;
    },
    ...(transitionWithAudit
      ? {
          transitionWithAudit: (transitionInput) => {
            assertBoundSweepId(transitionInput.sweepId);
            if (released || lost) {
              throw executionLeaseLost();
            }
            const transitioned = transitionWithAudit({
              ...transitionInput,
              executionLease: leaseInput(),
            });
            if (!transitioned) {
              markLost();
              throw executionLeaseLost();
            }
            return transitioned;
          },
        }
      : {}),
    cancelIfUnchangedAndUnsubmitted: (sweepId, cancelInput) => {
      assertBoundSweepId(sweepId);
      assertOwned();
      return input.jobStore.cancelIfUnchangedAndUnsubmitted?.(sweepId, cancelInput);
    },
    get: (sweepId) => {
      assertBoundSweepId(sweepId);
      assertOwned();
      return input.jobStore.get(sweepId);
    },
    findByIdempotencyKey: (idempotencyKey) => {
      assertOwned();
      return input.jobStore.findByIdempotencyKey(idempotencyKey);
    },
    findByPreviewIntentHash: (previewIntentHash) => {
      assertOwned();
      return input.jobStore.findByPreviewIntentHash(previewIntentHash);
    },
    findActive: () => {
      assertOwned();
      return input.jobStore.findActive();
    },
    list: (limit) => {
      assertOwned();
      return input.jobStore.list(limit);
    },
    summary: () => {
      assertOwned();
      return input.jobStore.summary();
    },
  };

  return {
    jobStore,
    bindAgentWallet<T extends object>(agentWallet: T): T {
      return new Proxy(agentWallet, {
        get(target, property, receiver) {
          const value = Reflect.get(target, property, receiver) as unknown;
          if (typeof value !== "function") {
            return value;
          }
          if (property === "executeQuote") {
            return (...args: unknown[]) => {
              assertWalletExecutionOwned();
              const existingOptions = args[2];
              const inheritedAssert = typeof existingOptions === "object" && existingOptions !== null &&
                typeof (existingOptions as { assertCanExecute?: unknown }).assertCanExecute === "function"
                ? (existingOptions as { assertCanExecute: () => void | Promise<void> }).assertCanExecute
                : undefined;
              return Reflect.apply(value, target, [
                ...args.slice(0, 2),
                {
                  ...(typeof existingOptions === "object" && existingOptions !== null ? existingOptions : {}),
                  signal: executionAbortController.signal,
                  assertCanExecute: async () => {
                    assertWalletExecutionOwned();
                    await inheritedAssert?.();
                    assertWalletExecutionOwned();
                  },
                },
              ]);
            };
          }
          return (...args: unknown[]) => {
            assertWalletExecutionOwned();
            return Reflect.apply(value, target, args);
          };
        },
      });
    },
    bindStatusStore(statusStore: StatusStore): StatusStore {
      return {
        addEvent(sweepId, type, userVisibleMessage, metadata) {
          assertBoundSweepId(sweepId);
          assertOwned();
          return statusStore.addEvent(sweepId, type, userVisibleMessage, metadata);
        },
        events(sweepId) {
          assertBoundSweepId(sweepId);
          assertOwned();
          return statusStore.events(sweepId);
        },
      };
    },
    assertOwned,
    startHeartbeat() {
      assertOwned();
      if (heartbeat) {
        throw new SweepDustError("Execution lease heartbeat is already active", "INVARIANT_FAILED", {
          stage: "execution_lease_heartbeat",
        });
      }
      heartbeat = setInterval(() => {
        try {
          assertOwned();
        } catch {
          stopHeartbeat();
        }
      }, sweepJobExecutionLeaseHeartbeatMilliseconds);
      heartbeat.unref?.();
      return stopHeartbeat;
    },
    release() {
      if (released) {
        return;
      }
      stopHeartbeat();
      released = true;
      release(input.sweepId, ownerToken);
    },
  };
}

function readClock(clock: Clock): number {
  const nowUnixSeconds = clock();
  if (!Number.isSafeInteger(nowUnixSeconds) || nowUnixSeconds < 0) {
    throw new SweepDustError("Execution lease clock is invalid", "INVARIANT_FAILED", {
      stage: "execution_lease_clock",
    });
  }
  return nowUnixSeconds;
}

function executionLeaseLost(): SweepDustError {
  return new SweepDustError("Sweep job execution lease was lost", "INVARIANT_FAILED", {
    stage: "execution_lease_lost",
  });
}

export function isSweepJobExecutionLeaseLostError(error: unknown): boolean {
  return error instanceof SweepDustError && error.details?.["stage"] === "execution_lease_lost";
}
