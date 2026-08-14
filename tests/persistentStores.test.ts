import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  assertSqliteStorageForExecution,
  assertStorageHardeningForExecution as assertStorageHardeningForExecutionWithRealCapacity,
  createPersistentJobStore,
  createPersistentStatusStore,
  readPersistentAuditEvents,
  storageHardeningBlockersForExecution as storageHardeningBlockersForExecutionWithRealCapacity,
} from "../src/storage/persistentStores.js";
import {
  minimumFreeStorageBytesForExecution,
  type StorageCapacityReport,
} from "../src/storage/storageCapacity.js";
import { migrateSqliteSchemaWithVerifiedBackup } from "../src/storage/sqliteStores.js";

const passingStorageCapacity: StorageCapacityReport = {
  status: "pass",
  minimumFreeBytes: minimumFreeStorageBytesForExecution,
  availableBytes: minimumFreeStorageBytesForExecution * 2,
};

function storageHardeningBlockersForExecution(
  paths: Parameters<typeof storageHardeningBlockersForExecutionWithRealCapacity>[0],
  env?: NodeJS.ProcessEnv,
  capacityReport: StorageCapacityReport = passingStorageCapacity,
) {
  return storageHardeningBlockersForExecutionWithRealCapacity(paths, env, capacityReport);
}

function assertStorageHardeningForExecution(
  paths: Parameters<typeof assertStorageHardeningForExecutionWithRealCapacity>[0],
  env?: NodeJS.ProcessEnv,
  capacityReport: StorageCapacityReport = passingStorageCapacity,
) {
  return assertStorageHardeningForExecutionWithRealCapacity(paths, env, capacityReport);
}

describe("persistent store factories", () => {
  it("uses the atomic state file by default for jobs and audit", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
    };

    const jobStore = createPersistentJobStore(paths, {});
    const statusStore = createPersistentStatusStore(paths, {});

    jobStore.create({
      sweepId: "sweep-1",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    statusStore.addEvent("sweep-1", "executing", "Executing");

    expect(JSON.parse(readFileSync(paths.statePath, "utf8"))).toMatchObject({
      version: 1,
      jobs: [{ sweepId: "sweep-1" }],
      audit: [{ sweepId: "sweep-1", type: "executing" }],
    });
    expect(existsSync(paths.jobLogPath)).toBe(false);
    expect(existsSync(paths.auditLogPath)).toBe(false);
    expect(readPersistentAuditEvents(paths, "sweep-1", {})).toHaveLength(1);
  });

  it("keeps legacy JSONL storage behind an explicit storage kind", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
    };
    const env = { SWEEP_DUST_STORAGE_KIND: "jsonl" };

    const jobStore = createPersistentJobStore(paths, env);
    const statusStore = createPersistentStatusStore(paths, env);

    jobStore.create({
      sweepId: "sweep-1",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    statusStore.addEvent("sweep-1", "executing", "Executing");

    expect(existsSync(paths.statePath)).toBe(false);
    expect(readFileSync(paths.jobLogPath, "utf8")).toContain("sweep-1");
    expect(readFileSync(paths.auditLogPath, "utf8")).toContain("executing");
    expect(readPersistentAuditEvents(paths, "sweep-1", env)).toHaveLength(1);
  });

  it("uses SQLite storage when explicitly configured", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    const env = { SWEEP_DUST_STORAGE_KIND: "sqlite" };

    const jobStore = createPersistentJobStore(paths, env);
    const statusStore = createPersistentStatusStore(paths, env);

    jobStore.create({
      sweepId: "sweep-1",
      mode: "execute",
      idempotencyKey: "attempt-1",
      previewIntentHash: "a".repeat(64),
      tokenRegistryHash: "b".repeat(64),
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("sweep-1", {
      status: "awaiting_mfa",
      quoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
      executionAttempts: [{
        quoteId: "quote-1",
        pollingId: "poll-1",
        executionGroupChainId: 59144,
        executionGroupStepCount: 1,
      }],
    });
    statusStore.addEvent("sweep-1", "executing", "Executing", { amountRaw: 1n });

    const reloadedJobStore = createPersistentJobStore(paths, env);

    expect(reloadedJobStore.get("sweep-1")).toMatchObject({
      sweepId: "sweep-1",
      status: "awaiting_mfa",
      idempotencyKey: "attempt-1",
      previewIntentHash: "a".repeat(64),
      tokenRegistryHash: "b".repeat(64),
      quoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
      executionAttempts: [{
        quoteId: "quote-1",
        pollingId: "poll-1",
        executionGroupChainId: 59144,
        executionGroupStepCount: 1,
      }],
    });
    expect(reloadedJobStore.findByIdempotencyKey("attempt-1")?.sweepId).toBe("sweep-1");
    expect(reloadedJobStore.findByPreviewIntentHash("a".repeat(64))?.sweepId).toBe("sweep-1");
    expect(reloadedJobStore.findActive()?.sweepId).toBe("sweep-1");
    expect(reloadedJobStore.summary()).toEqual({
      total: 1,
      byStatus: {
        queued: 0,
        running: 0,
        awaiting_mfa: 1,
        completed: 0,
        failed: 0,
        cancelled: 0,
      },
      latestUpdatedAtUnixSeconds: expect.any(Number),
    });
    expect(readPersistentAuditEvents(paths, "sweep-1", env)).toEqual([
      expect.objectContaining({
        sweepId: "sweep-1",
        type: "executing",
        metadata: { amountRaw: "1" },
      }),
    ]);
    expect(existsSync(paths.sqlitePath)).toBe(true);
    expect(existsSync(paths.statePath)).toBe(false);
    expect(existsSync(paths.jobLogPath)).toBe(false);
    expect(existsSync(paths.auditLogPath)).toBe(false);
  });

  it("atomically reserves one SQLite execution across independent store connections", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-reservation-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    const env = { SWEEP_DUST_STORAGE_KIND: "sqlite" };
    const firstStore = createPersistentJobStore(paths, env);
    const secondStore = createPersistentJobStore(paths, env);
    const firstInput = {
      sweepId: "sweep-reserved-1",
      mode: "execute" as const,
      idempotencyKey: "attempt-reserved-1",
      previewIntentHash: "a".repeat(64),
      tokenRegistryHash: "b".repeat(64),
      userAccount: "pending",
      sourceChainIds: [1, 8453],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
    };

    const first = firstStore.reserveExecution(firstInput);
    const duplicate = secondStore.reserveExecution({ ...firstInput, sweepId: "unused-duplicate-id" });

    expect(first).toMatchObject({ duplicate: false, job: { sweepId: "sweep-reserved-1", status: "queued" } });
    expect(first.job).toMatchObject({
      chainExecutionTotalCount: 2,
      chainExecutionCompletedCount: 0,
      chainExecutionFailedCount: 0,
      chainExecutionRemainingCount: 2,
    });
    expect(duplicate).toMatchObject({ duplicate: true, job: { sweepId: "sweep-reserved-1" } });
    expect(() => secondStore.reserveExecution({
      ...firstInput,
      sweepId: "sweep-conflicting-binding",
      tokenRegistryHash: "f".repeat(64),
    })).toThrow(expect.objectContaining({ code: "IDEMPOTENCY_KEY_CONFLICT" }));
    expect(() => secondStore.reserveExecution({
      ...firstInput,
      sweepId: "sweep-conflicting-key",
      previewIntentHash: "c".repeat(64),
    })).toThrow(expect.objectContaining({ code: "IDEMPOTENCY_KEY_CONFLICT" }));
    expect(() => secondStore.reserveExecution({
      ...firstInput,
      sweepId: "sweep-replayed-preview",
      idempotencyKey: "attempt-reserved-2",
    })).toThrow(expect.objectContaining({ code: "PREVIEW_INTENT_REPLAYED" }));
    expect(() => secondStore.reserveExecution({
      ...firstInput,
      sweepId: "sweep-active-conflict",
      idempotencyKey: "attempt-reserved-3",
      previewIntentHash: "d".repeat(64),
    })).toThrow(expect.objectContaining({ code: "ACTIVE_JOB_EXISTS" }));
    expect(() => firstStore.update("sweep-reserved-1", {
      tokenRegistryHash: "f".repeat(64),
    })).toThrow(expect.objectContaining({
      code: "INVARIANT_FAILED",
      details: { field: "tokenRegistryHash" },
    }));

    firstStore.update("sweep-reserved-1", { status: "completed" });
    expect(() => secondStore.reserveExecution({
      ...firstInput,
      idempotencyKey: "attempt-reserved-same-id",
      previewIntentHash: "9".repeat(64),
    })).toThrow(/already exists/);
    expect(firstStore.get("sweep-reserved-1")).toMatchObject({
      previewIntentHash: "a".repeat(64),
      status: "completed",
    });
    expect(secondStore.reserveExecution({
      ...firstInput,
      sweepId: "sweep-reserved-2",
      idempotencyKey: "attempt-reserved-4",
      previewIntentHash: "e".repeat(64),
    })).toMatchObject({ duplicate: false, job: { sweepId: "sweep-reserved-2" } });

    firstStore.close?.();
    secondStore.close?.();
  });

  it("serializes execution leases across independent SQLite connections", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-lease-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    const env = { SWEEP_DUST_STORAGE_KIND: "sqlite" };
    const firstStore = createPersistentJobStore(paths, env);
    const secondStore = createPersistentJobStore(paths, env);
    const firstOwner = "a".repeat(43);
    const secondOwner = "b".repeat(43);

    firstStore.create({
      sweepId: "sweep-leased",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [8453],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
    });

    expect(firstStore.acquireExecutionLease?.({
      sweepId: "sweep-leased",
      ownerToken: firstOwner,
      nowUnixSeconds: 100,
      ttlSeconds: 5,
    })).toBe(true);
    expect(secondStore.acquireExecutionLease?.({
      sweepId: "sweep-leased",
      ownerToken: secondOwner,
      nowUnixSeconds: 104,
      ttlSeconds: 5,
    })).toBe(false);
    expect(firstStore.renewExecutionLease?.({
      sweepId: "sweep-leased",
      ownerToken: firstOwner,
      nowUnixSeconds: 104,
      ttlSeconds: 5,
    })).toBe(true);
    expect(secondStore.acquireExecutionLease?.({
      sweepId: "sweep-leased",
      ownerToken: secondOwner,
      nowUnixSeconds: 108,
      ttlSeconds: 5,
    })).toBe(false);
    expect(firstStore.renewExecutionLease?.({
      sweepId: "sweep-leased",
      ownerToken: firstOwner,
      nowUnixSeconds: 109,
      ttlSeconds: 5,
    })).toBe(false);
    expect(secondStore.acquireExecutionLease?.({
      sweepId: "sweep-leased",
      ownerToken: secondOwner,
      nowUnixSeconds: 109,
      ttlSeconds: 5,
    })).toBe(true);
    expect(firstStore.updateWithExecutionLease?.({
      sweepId: "sweep-leased",
      ownerToken: firstOwner,
      nowUnixSeconds: 110,
      ttlSeconds: 5,
    }, { status: "running" })).toBeUndefined();
    expect(secondStore.get("sweep-leased")?.status).toBe("queued");
    expect(secondStore.updateWithExecutionLease?.({
      sweepId: "sweep-leased",
      ownerToken: secondOwner,
      nowUnixSeconds: 110,
      ttlSeconds: 5,
    }, { status: "running" })).toMatchObject({ status: "running" });
    expect(firstStore.renewExecutionLease?.({
      sweepId: "sweep-leased",
      ownerToken: firstOwner,
      nowUnixSeconds: 110,
      ttlSeconds: 5,
    })).toBe(false);

    secondStore.releaseExecutionLease?.("sweep-leased", secondOwner);
    expect(firstStore.acquireExecutionLease?.({
      sweepId: "sweep-leased",
      ownerToken: firstOwner,
      nowUnixSeconds: 110,
      ttlSeconds: 5,
    })).toBe(true);

    firstStore.close?.();
    secondStore.close?.();
  });

  it("commits a leased job transition and audit event in one SQLite transaction", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-transition-audit-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    const env = {
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
    };
    const jobStore = createPersistentJobStore(paths, env);
    const statusStore = createPersistentStatusStore(paths, env);
    const ownerToken = "a".repeat(43);
    jobStore.create({
      sweepId: "sweep-transition-audit",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [8453],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
    });
    expect(jobStore.acquireExecutionLease?.({
      sweepId: "sweep-transition-audit",
      ownerToken,
      nowUnixSeconds: 100,
      ttlSeconds: 5,
    })).toBe(true);

    expect(jobStore.transitionWithAudit?.({
      sweepId: "sweep-transition-audit",
      executionLease: {
        sweepId: "sweep-transition-audit",
        ownerToken,
        nowUnixSeconds: 101,
        ttlSeconds: 5,
      },
      patch: { status: "running" },
      audit: {
        type: "executing",
        userVisibleMessage: "Executing reviewed batch",
        metadata: { operationCount: 2 },
      },
    })).toMatchObject({
      job: { status: "running" },
      event: { type: "executing", metadata: { operationCount: 2 } },
    });
    expect(statusStore.events("sweep-transition-audit")).toHaveLength(1);

    const pendingFirst = statusStore.addEvent(
      "sweep-transition-audit",
      "executing",
      "Request remains pending",
      { status: "PENDING" },
    );
    const pendingDuplicate = statusStore.addEvent(
      "sweep-transition-audit",
      "executing",
      "Request remains pending",
      { status: "PENDING" },
    );
    expect(pendingDuplicate).toEqual(pendingFirst);
    expect(statusStore.events("sweep-transition-audit")).toHaveLength(2);

    expect(() => jobStore.transitionWithAudit?.({
      sweepId: "sweep-transition-audit",
      executionLease: {
        sweepId: "sweep-transition-audit",
        ownerToken,
        nowUnixSeconds: 102,
        ttlSeconds: 5,
      },
      patch: { status: "failed", errors: ["audit_failure"] },
      audit: {
        type: "failed",
        userVisibleMessage: "This event must roll back",
        metadata: { oversized: "x".repeat(70_000) },
      },
    })).toThrow("metadata exceeds the bounded size");
    expect(jobStore.get("sweep-transition-audit")).toMatchObject({ status: "running", errors: [] });
    expect(statusStore.events("sweep-transition-audit")).toHaveLength(2);

    expect(jobStore.transitionWithAudit?.({
      sweepId: "sweep-transition-audit",
      executionLease: {
        sweepId: "sweep-transition-audit",
        ownerToken: "b".repeat(43),
        nowUnixSeconds: 103,
        ttlSeconds: 5,
      },
      patch: { status: "failed" },
      audit: { type: "failed", userVisibleMessage: "Wrong owner" },
    })).toBeUndefined();
    expect(jobStore.get("sweep-transition-audit")?.status).toBe("running");
    expect(statusStore.events("sweep-transition-audit")).toHaveLength(2);

    jobStore.close?.();
    statusStore.close?.();
  });

  it("preserves the SQLite audit head after a competing execution reservation rolls back", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-competing-reservation-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    const env = { SWEEP_DUST_STORAGE_KIND: "sqlite" };
    const firstStore = createPersistentJobStore(paths, env);
    const secondStore = createPersistentJobStore(paths, env);
    const ownerToken = "a".repeat(43);

    firstStore.reserveExecution({
      sweepId: "sweep-first",
      mode: "execute",
      idempotencyKey: "first-idempotency-key",
      previewIntentHash: "1".repeat(64),
      tokenRegistryHash: "2".repeat(64),
      userAccount: "0x1111111111111111111111111111111111111111",
      sourceChainIds: [8453],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
    });
    expect(firstStore.acquireExecutionLease?.({
      sweepId: "sweep-first",
      ownerToken,
      nowUnixSeconds: 100,
      ttlSeconds: 10,
    })).toBe(true);
    expect(firstStore.transitionWithAudit?.({
      sweepId: "sweep-first",
      executionLease: {
        sweepId: "sweep-first",
        ownerToken,
        nowUnixSeconds: 101,
        ttlSeconds: 10,
      },
      patch: { status: "running" },
      audit: { type: "executing", userVisibleMessage: "Executing reviewed batch" },
    })?.job.status).toBe("running");

    expect(() => secondStore.reserveExecution({
      sweepId: "sweep-second",
      mode: "execute",
      idempotencyKey: "second-idempotency-key",
      previewIntentHash: "3".repeat(64),
      tokenRegistryHash: "4".repeat(64),
      userAccount: "0x1111111111111111111111111111111111111111",
      sourceChainIds: [8453],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
    })).toThrowError(expect.objectContaining({ code: "ACTIVE_JOB_EXISTS" }));

    expect(firstStore.transitionWithAudit?.({
      sweepId: "sweep-first",
      executionLease: {
        sweepId: "sweep-first",
        ownerToken,
        nowUnixSeconds: 102,
        ttlSeconds: 10,
      },
      patch: { status: "completed" },
      audit: { type: "completed", userVisibleMessage: "Reviewed batch completed" },
    })?.job.status).toBe("completed");

    firstStore.close?.();
    secondStore.close?.();
  });

  it("atomically blocks SQLite cancellation while a live execution lease exists", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-cancel-lease-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    const env = { SWEEP_DUST_STORAGE_KIND: "sqlite" };
    const workerStore = createPersistentJobStore(paths, env);
    const operatorStore = createPersistentJobStore(paths, env);
    const ownerToken = "a".repeat(43);
    const created = workerStore.create({
      sweepId: "sweep-cancel-race",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [8453],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
    });
    expect(workerStore.acquireExecutionLease?.({
      sweepId: created.sweepId,
      ownerToken,
      nowUnixSeconds: 100,
      ttlSeconds: 5,
    })).toBe(true);

    const cancelInput = {
      expectedStatus: "queued" as const,
      expectedUpdatedAtUnixSeconds: created.updatedAtUnixSeconds,
      nowUnixSeconds: 104,
      errorCode: "cancelled_after_stale_no_submission_evidence",
    };
    expect(operatorStore.cancelIfUnchangedAndUnsubmitted?.(created.sweepId, cancelInput)).toBeUndefined();
    expect(operatorStore.get(created.sweepId)?.status).toBe("queued");

    expect(operatorStore.cancelIfUnchangedAndUnsubmitted?.(created.sweepId, {
      ...cancelInput,
      nowUnixSeconds: 105,
    })).toMatchObject({ status: "cancelled" });
    expect(workerStore.updateWithExecutionLease?.({
      sweepId: created.sweepId,
      ownerToken,
      nowUnixSeconds: 105,
      ttlSeconds: 5,
    }, { status: "running" })).toBeUndefined();
    expect(workerStore.acquireExecutionLease?.({
      sweepId: created.sweepId,
      ownerToken: "b".repeat(43),
      nowUnixSeconds: 105,
      ttlSeconds: 5,
    })).toBe(false);

    workerStore.close?.();
    operatorStore.close?.();
  });

  it("fails closed when SQLite reservation columns drift from the authenticated job payload", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-index-payload-drift-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    const env = {
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
    };
    const store = createPersistentJobStore(paths, env);
    store.reserveExecution({
      sweepId: "sweep-bound",
      mode: "execute",
      idempotencyKey: "attempt-bound",
      previewIntentHash: "a".repeat(64),
      tokenRegistryHash: "b".repeat(64),
      userAccount: "pending",
      sourceChainIds: [8453],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
    });
    store.close?.();

    const sqlite = createRequire(import.meta.url)("node:sqlite") as {
      DatabaseSync: new (path: string) => { exec(sql: string): void; close(): void };
    };
    const tamperedDb = new sqlite.DatabaseSync(paths.sqlitePath);
    tamperedDb.exec(`
      update sweep_jobs
      set status = 'failed',
          idempotency_key = 'tampered-key',
          preview_intent_hash = '${"c".repeat(64)}'
      where sweep_id = 'sweep-bound';
    `);
    tamperedDb.close();

    let reloaded: ReturnType<typeof createPersistentJobStore> | undefined;
    let failure: unknown;
    try {
      reloaded = createPersistentJobStore(paths, env);
      reloaded.reserveExecution({
        sweepId: "sweep-new",
        mode: "execute",
        idempotencyKey: "attempt-new",
        previewIntentHash: "d".repeat(64),
        tokenRegistryHash: "b".repeat(64),
        userAccount: "pending",
        sourceChainIds: [8453],
        destinationChainId: 8453,
        destinationSymbol: "ETH",
      });
    } catch (error) {
      failure = error;
    } finally {
      reloaded?.close?.();
    }

    expect(failure).toMatchObject({
      name: "SweepDustError",
      message: "SQLite job index columns do not match the authenticated payload",
      code: "INVARIANT_FAILED",
      details: { recoveryAction: expect.any(String) },
    });
    expect(JSON.stringify(failure)).not.toContain("attempt-bound");
    expect(JSON.stringify(failure)).not.toContain("tampered-key");
  });

  it("does not authenticate a plaintext SQLite payload when an encryption key is enabled later", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-plaintext-sqlite-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    const plaintextStore = createPersistentJobStore(paths, { SWEEP_DUST_STORAGE_KIND: "sqlite" });
    plaintextStore.create({
      sweepId: "sweep-plaintext",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [8453],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
    });
    plaintextStore.close?.();

    const encryptedEnv = {
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
    };
    expect(() => createPersistentJobStore(paths, encryptedEnv)).toThrow(
      "SQLite payload is not encrypted with the configured local state key",
    );

    const sqlite = createRequire(import.meta.url)("node:sqlite") as {
      DatabaseSync: new (path: string) => {
        prepare(sql: string): { get(): Record<string, unknown> };
        close(): void;
      };
    };
    const inspectedDb = new sqlite.DatabaseSync(paths.sqlitePath);
    expect(inspectedDb.prepare("select binding_hash from sweep_jobs limit 1").get()["binding_hash"]).toBeNull();
    inspectedDb.close();
  });

  it("restores a missing keyed binding only for an encrypted SQLite payload", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-encrypted-binding-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    const env = {
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
    };
    const store = createPersistentJobStore(paths, env);
    store.create({
      sweepId: "sweep-encrypted",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [8453],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
    });
    store.close?.();

    const sqlite = createRequire(import.meta.url)("node:sqlite") as {
      DatabaseSync: new (path: string) => {
        exec(sql: string): void;
        prepare(sql: string): { get(): Record<string, unknown> };
        close(): void;
      };
    };
    const modifiedDb = new sqlite.DatabaseSync(paths.sqlitePath);
    modifiedDb.exec("update sweep_jobs set binding_hash = null where sweep_id = 'sweep-encrypted'");
    modifiedDb.close();

    const reloaded = createPersistentJobStore(paths, env);
    expect(reloaded.get("sweep-encrypted")).toMatchObject({ sweepId: "sweep-encrypted" });
    reloaded.close?.();

    const inspectedDb = new sqlite.DatabaseSync(paths.sqlitePath);
    expect(inspectedDb.prepare("select binding_hash from sweep_jobs limit 1").get()["binding_hash"])
      .toMatch(/^[a-f0-9]{64}$/u);
    inspectedDb.close();
  });

  it("fails closed when SQLite audit columns drift from the authenticated event payload", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-audit-payload-drift-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    const env = {
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
    };
    const statusStore = createPersistentStatusStore(paths, env);
    statusStore.addEvent("sweep-bound", "executing", "Executing reviewed route");
    statusStore.close?.();

    const sqlite = createRequire(import.meta.url)("node:sqlite") as {
      DatabaseSync: new (path: string) => { exec(sql: string): void; close(): void };
    };
    const tamperedDb = new sqlite.DatabaseSync(paths.sqlitePath);
    tamperedDb.exec(`
      update audit_events
      set sweep_id = 'hidden-sweep', timestamp_unix_seconds = 999
      where sweep_id = 'sweep-bound';
    `);
    tamperedDb.close();

    let failure: unknown;
    try {
      readPersistentAuditEvents(paths, "sweep-bound", env);
    } catch (error) {
      failure = error;
    }

    expect(failure).toMatchObject({
      name: "SweepDustError",
      message: "SQLite audit index columns do not match the authenticated payload",
      code: "INVARIANT_FAILED",
      details: { recoveryAction: expect.any(String) },
    });
    expect(JSON.stringify(failure)).not.toContain("sweep-bound");
    expect(JSON.stringify(failure)).not.toContain("hidden-sweep");
  });

  it("detects audit-row tampering on a live store when the affected sweep is read", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-live-audit-drift-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    const env = {
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
    };
    const statusStore = createPersistentStatusStore(paths, env);
    statusStore.addEvent("sweep-live", "executing", "Executing reviewed route");

    const sqlite = createRequire(import.meta.url)("node:sqlite") as {
      DatabaseSync: new (path: string) => { exec(sql: string): void; close(): void };
    };
    const tamperedDb = new sqlite.DatabaseSync(paths.sqlitePath);
    tamperedDb.exec("update audit_events set event_json = event_json || 'x' where sweep_id = 'sweep-live'");
    tamperedDb.close();

    expect(() => statusStore.events("sweep-live"))
      .toThrow("SQLite audit index columns do not match the authenticated payload");
    statusStore.close?.();
  });

  it("detects deletion from the middle of an authenticated SQLite audit sequence", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-audit-deletion-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    const env = {
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
    };
    const statusStore = createPersistentStatusStore(paths, env);
    statusStore.addEvent("sweep-delete", "executing", "Executing reviewed route");
    statusStore.addEvent("sweep-delete", "completed", "Completed reviewed route");
    statusStore.close?.();

    const sqlite = createRequire(import.meta.url)("node:sqlite") as {
      DatabaseSync: new (path: string) => { exec(sql: string): void; close(): void };
    };
    const tamperedDb = new sqlite.DatabaseSync(paths.sqlitePath);
    tamperedDb.exec("delete from audit_events where id = 'sweep-delete-1'");
    tamperedDb.close();

    expect(() => readPersistentAuditEvents(paths, "sweep-delete", env))
      .toThrow("SQLite audit sequence is inconsistent");
  });

  it("detects deletion from the tail of an authenticated SQLite audit sequence", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-audit-tail-deletion-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    const env = {
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
    };
    const statusStore = createPersistentStatusStore(paths, env);
    statusStore.addEvent("sweep-tail", "executing", "Executing reviewed route");
    statusStore.addEvent("sweep-tail", "completed", "Completed reviewed route");
    statusStore.close?.();

    const sqlite = createRequire(import.meta.url)("node:sqlite") as {
      DatabaseSync: new (path: string) => { exec(sql: string): void; close(): void };
    };
    const tamperedDb = new sqlite.DatabaseSync(paths.sqlitePath);
    tamperedDb.exec("delete from audit_events where id = 'sweep-tail-2'");
    tamperedDb.close();

    expect(() => readPersistentAuditEvents(paths, "sweep-tail", env))
      .toThrow("SQLite audit sequence is inconsistent");
  });

  it("does not re-bootstrap authenticated audit heads after all heads are deleted", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-audit-head-reset-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    const env = {
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
    };
    const statusStore = createPersistentStatusStore(paths, env);
    statusStore.addEvent("sweep-head-reset", "executing", "Executing reviewed route");
    statusStore.close?.();

    const sqlite = createRequire(import.meta.url)("node:sqlite") as {
      DatabaseSync: new (path: string) => { exec(sql: string): void; close(): void };
    };
    const tamperedDb = new sqlite.DatabaseSync(paths.sqlitePath);
    tamperedDb.exec("delete from audit_heads");
    tamperedDb.close();

    expect(() => readPersistentAuditEvents(paths, "sweep-head-reset", env))
      .toThrow("SQLite audit sequence is inconsistent");
  });

  it("detects deletion of all authenticated audit events and heads", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-audit-total-reset-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    const env = {
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
    };
    const statusStore = createPersistentStatusStore(paths, env);
    statusStore.addEvent("sweep-total-reset", "executing", "Executing reviewed route");
    statusStore.close?.();

    const sqlite = createRequire(import.meta.url)("node:sqlite") as {
      DatabaseSync: new (path: string) => { exec(sql: string): void; close(): void };
    };
    const tamperedDb = new sqlite.DatabaseSync(paths.sqlitePath);
    tamperedDb.exec("delete from audit_events; delete from audit_heads;");
    tamperedDb.close();

    expect(() => readPersistentAuditEvents(paths, undefined, env))
      .toThrow("SQLite audit sequence is inconsistent");
  });

  it("rejects a forged audit head after tail deletion", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-audit-head-forgery-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    const env = {
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
    };
    const statusStore = createPersistentStatusStore(paths, env);
    statusStore.addEvent("sweep-head", "executing", "Executing reviewed route");
    statusStore.addEvent("sweep-head", "completed", "Completed reviewed route");
    statusStore.close?.();

    const sqlite = createRequire(import.meta.url)("node:sqlite") as {
      DatabaseSync: new (path: string) => { exec(sql: string): void; close(): void };
    };
    const tamperedDb = new sqlite.DatabaseSync(paths.sqlitePath);
    tamperedDb.exec(`
      delete from audit_events where id = 'sweep-head-2';
      update audit_heads
      set event_count = 1, last_event_id = 'sweep-head-1'
      where sweep_id = 'sweep-head';
    `);
    tamperedDb.close();

    expect(() => readPersistentAuditEvents(paths, "sweep-head", env))
      .toThrow("SQLite audit sequence is inconsistent");
  });

  it("stores keyed bindings and rejects ciphertext tampering before reservation or audit reads", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-ciphertext-drift-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    const env = {
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
    };
    const jobStore = createPersistentJobStore(paths, env);
    const statusStore = createPersistentStatusStore(paths, env);
    jobStore.reserveExecution({
      sweepId: "sweep-bound",
      mode: "execute",
      idempotencyKey: "attempt-bound",
      previewIntentHash: "a".repeat(64),
      tokenRegistryHash: "b".repeat(64),
      userAccount: "pending",
      sourceChainIds: [8453],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
    });
    statusStore.addEvent("sweep-bound", "executing", "Executing reviewed route");
    jobStore.close?.();
    statusStore.close?.();

    const sqlite = createRequire(import.meta.url)("node:sqlite") as {
      DatabaseSync: new (path: string) => {
        exec(sql: string): void;
        prepare(sql: string): { get(): Record<string, unknown> };
        close(): void;
      };
    };
    const tamperedDb = new sqlite.DatabaseSync(paths.sqlitePath);
    const jobBinding = tamperedDb.prepare("select binding_hash from sweep_jobs limit 1").get();
    const auditBinding = tamperedDb.prepare("select binding_hash from audit_events limit 1").get();
    expect(jobBinding["binding_hash"]).toMatch(/^[a-f0-9]{64}$/u);
    expect(auditBinding["binding_hash"]).toMatch(/^[a-f0-9]{64}$/u);
    tamperedDb.exec("update sweep_jobs set job_json = job_json || 'x'");
    tamperedDb.exec("update audit_events set event_json = event_json || 'x'");
    tamperedDb.close();

    expect(() => createPersistentJobStore(paths, env))
      .toThrow("SQLite job index columns do not match the authenticated payload");
    expect(() => readPersistentAuditEvents(paths, "sweep-bound", env))
      .toThrow("SQLite audit index columns do not match the authenticated payload");
  });

  it("fails closed on a corrupt SQLite database without exposing its path or contents", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-corrupt-db-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    writeFileSync(paths.sqlitePath, "not-a-sqlite-database secret-marker", "utf8");

    let failure: unknown;
    try {
      createPersistentJobStore(paths, {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
      });
    } catch (error) {
      failure = error;
    }

    expect(failure).toMatchObject({
      name: "SweepDustError",
      message: "SQLite storage integrity check failed",
      code: "INVARIANT_FAILED",
      details: { recoveryAction: expect.any(String) },
    });
    expect(JSON.stringify(failure)).not.toContain(paths.sqlitePath);
    expect(JSON.stringify(failure)).not.toContain("secret-marker");
  });

  it("fails closed without exposing conflicting legacy SQLite reservation bindings", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-legacy-conflict-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    const sqlite = createRequire(import.meta.url)("node:sqlite") as {
      DatabaseSync: new (path: string) => { exec(sql: string): void; close(): void };
    };
    const legacyDb = new sqlite.DatabaseSync(paths.sqlitePath);
    legacyDb.exec(`
      create table sweep_jobs (
        sweep_id text primary key,
        idempotency_key text,
        preview_intent_hash text,
        status text not null,
        updated_at_unix_seconds integer not null,
        job_json text not null
      );
      insert into sweep_jobs values
        ('legacy-1', 'legacy-secret-key', 'legacy-secret-preview', 'queued', 1, '{}'),
        ('legacy-2', 'legacy-secret-key', 'legacy-secret-preview', 'running', 2, '{}');
    `);
    legacyDb.close();

    let failure: unknown;
    try {
      await migrateSqliteSchemaWithVerifiedBackup(
        paths.sqlitePath,
        join(dir, "backup", "pre-migration.sqlite"),
      );
    } catch (error) {
      failure = error;
    }

    expect(failure).toMatchObject({
      name: "SweepDustError",
      message: "SQLite execution reservation state is inconsistent",
      code: "INVARIANT_FAILED",
      details: {
        duplicateIdempotencyBindingCount: 1,
        duplicatePreviewBindingCount: 1,
        activeExecutionCount: 2,
        recoveryAction: expect.any(String),
      },
    });
    expect(JSON.stringify(failure)).not.toContain("legacy-secret");
  });

  it("migrates legacy SQLite jobs that predate execution reservation columns", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-legacy-columns-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    const sqlite = createRequire(import.meta.url)("node:sqlite") as {
      DatabaseSync: new (path: string) => { exec(sql: string): void; close(): void };
    };
    const legacyDb = new sqlite.DatabaseSync(paths.sqlitePath);
    legacyDb.exec(`
      create table sweep_jobs (
        sweep_id text primary key,
        status text not null,
        updated_at_unix_seconds integer not null,
        job_json text not null
      );
    `);
    legacyDb.close();

    await migrateSqliteSchemaWithVerifiedBackup(
      paths.sqlitePath,
      join(dir, "backup", "pre-migration.sqlite"),
    );

    const store = createPersistentJobStore(paths, { SWEEP_DUST_STORAGE_KIND: "sqlite" });
    const created = store.create({
      sweepId: "migrated-sweep",
      mode: "execute",
      idempotencyKey: "migrated-attempt",
      previewIntentHash: "a".repeat(64),
      tokenRegistryHash: "b".repeat(64),
      userAccount: "pending",
      sourceChainIds: [8453],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
    });

    expect(created).toMatchObject({
      sweepId: "migrated-sweep",
      idempotencyKey: "migrated-attempt",
      previewIntentHash: "a".repeat(64),
    });
    store.close?.();
  });

  it("fails closed when a legacy database spoofs a reservation index name", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-index-conflict-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    const sqlite = createRequire(import.meta.url)("node:sqlite") as {
      DatabaseSync: new (path: string) => { exec(sql: string): void; close(): void };
    };
    const legacyDb = new sqlite.DatabaseSync(paths.sqlitePath);
    legacyDb.exec(`
      create table sweep_jobs (
        sweep_id text primary key,
        idempotency_key text,
        preview_intent_hash text,
        status text not null,
        updated_at_unix_seconds integer not null,
        job_json text not null
      );
      create unique index uq_sweep_jobs_idempotency_key
        on sweep_jobs(idempotency_key)
        where idempotency_key is not null and 0;
    `);
    legacyDb.close();

    let failure: unknown;
    try {
      await migrateSqliteSchemaWithVerifiedBackup(
        paths.sqlitePath,
        join(dir, "backup", "pre-migration.sqlite"),
      );
    } catch (error) {
      failure = error;
    }

    expect(failure).toMatchObject({
      name: "SweepDustError",
      message: "SQLite execution reservation indexes are invalid",
      code: "INVARIANT_FAILED",
      details: {
        invalidIndexCount: 1,
        recoveryAction: expect.any(String),
      },
    });
    expect(JSON.stringify(failure)).not.toMatch(/create\s+(?:unique\s+)?index|sweep_jobs\s*\(/iu);
  });

  it("accepts sqlite as a supported persistent storage kind", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };

    expect(() => createPersistentJobStore(paths, { SWEEP_DUST_STORAGE_KIND: "sqlite" })).not.toThrow();
    expect(() => createPersistentStatusStore(paths, { SWEEP_DUST_STORAGE_KIND: "sqlite" })).not.toThrow();
  });

  it("requires SQLite storage for real execution", () => {
    expect(() => assertSqliteStorageForExecution({ SWEEP_DUST_STORAGE_KIND: "sqlite" })).not.toThrow();
    expect(() => assertSqliteStorageForExecution({})).toThrow(
      "Real execution requires SWEEP_DUST_STORAGE_KIND=sqlite",
    );
    expect(() => assertSqliteStorageForExecution({ SWEEP_DUST_STORAGE_KIND: "jsonl" })).toThrow(
      "Real execution requires SWEEP_DUST_STORAGE_KIND=sqlite",
    );
  });

  it("blocks real execution when plaintext or stale atomic artifacts remain", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-hardening-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    writeFileSync(`${paths.statePath}.bak`, JSON.stringify({ jobs: [{ sweepId: "old" }] }), "utf8");
    writeFileSync(`${paths.statePath}.lock`, "locked", "utf8");
    writeFileSync(paths.jobLogPath, `${JSON.stringify({ sweepId: "legacy-job" })}\n`, "utf8");
    writeFileSync(paths.auditLogPath, `${JSON.stringify({ sweepId: "legacy-audit" })}\n`, "utf8");

    const blockers = storageHardeningBlockersForExecution(paths, {
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
    });

    expect(blockers).toEqual([
      "Real execution requires migrating plaintext storage artifacts with storage:migrate",
      "Real execution requires resolving the atomic state lock file",
    ]);
    expect(() =>
      assertStorageHardeningForExecution(paths, {
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
      })
    ).toThrow("Real execution requires hardened local storage");
  });

  it("blocks real execution when malformed encrypted-looking artifacts remain", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-malformed-envelope-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    writeFileSync(paths.statePath, JSON.stringify(malformedEncryptedEnvelope("sweep-dust-local-state")), "utf8");
    writeFileSync(
      paths.jobLogPath,
      `${JSON.stringify(malformedEncryptedEnvelope("sweep-dust-jsonl-job"))}\n`,
      "utf8",
    );

    const env = {
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
    };

    expect(storageHardeningBlockersForExecution(paths, env)).toEqual([
      "Real execution requires migrating plaintext storage artifacts with storage:migrate",
    ]);
    expect(() =>
      assertStorageHardeningForExecution(paths, env)
    ).toThrow("Real execution requires hardened local storage");
  });

  it("blocks real execution when SQLite sidecar lock or index metadata remains", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-sqlite-sidecar-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    writeFileSync(`${paths.sqlitePath}.lock`, "sqlite-lock-secret-not-for-output", "utf8");
    writeFileSync(`${paths.sqlitePath}-index-secret`, "sqlite-index-secret-not-for-output", "utf8");

    const env = {
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
    };

    expect(storageHardeningBlockersForExecution(paths, env)).toEqual([
      "Real execution requires manual review of SQLite sidecar lock/index metadata",
    ]);
    expect(() =>
      assertStorageHardeningForExecution(paths, env)
    ).toThrow("Real execution requires hardened local storage");
  });

  it("blocks real execution when SQLite corrupt artifacts remain", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-sqlite-corrupt-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    writeFileSync(`${paths.sqlitePath}.corrupt-secret`, "sqlite-corrupt-secret-not-for-output", "utf8");
    writeFileSync(`${paths.sqlitePath}-corrupt-secret`, "sqlite-corrupt-secret-not-for-output", "utf8");

    const env = {
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
    };

    expect(storageHardeningBlockersForExecution(paths, env)).toEqual([
      "Real execution requires manual review of corrupt SQLite storage artifacts",
    ]);
    expect(() =>
      assertStorageHardeningForExecution(paths, env)
    ).toThrow("Real execution requires hardened local storage");
  });

  it("blocks real execution when SQLite rollback journal metadata remains", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-sqlite-journal-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    writeFileSync(`${paths.sqlitePath}-journal`, "sqlite-journal-secret-not-for-output", "utf8");

    const env = {
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
    };

    expect(storageHardeningBlockersForExecution(paths, env)).toEqual([
      "Real execution requires manual review of SQLite rollback journal metadata",
    ]);
    expect(() =>
      assertStorageHardeningForExecution(paths, env)
    ).toThrow("Real execution requires hardened local storage");
  });

  it("blocks real execution when SQLite master journal metadata remains", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-sqlite-master-journal-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    writeFileSync(`${paths.sqlitePath}-mj7B1A9D8B1`, "master-journal-secret-not-for-output", "utf8");

    const env = {
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
    };

    expect(storageHardeningBlockersForExecution(paths, env)).toEqual([
      "Real execution requires manual review of SQLite rollback journal metadata",
    ]);
    expect(() =>
      assertStorageHardeningForExecution(paths, env)
    ).toThrow("Real execution requires hardened local storage");
  });

  it("blocks real execution when SQLite WAL or SHM metadata is orphaned", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-sqlite-orphaned-wal-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    writeFileSync(`${paths.sqlitePath}-wal`, "sqlite-wal-secret-not-for-output", "utf8");
    writeFileSync(`${paths.sqlitePath}-shm`, "sqlite-shm-secret-not-for-output", "utf8");

    const env = {
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
    };

    expect(storageHardeningBlockersForExecution(paths, env)).toEqual([
      "Real execution requires manual review of orphaned SQLite WAL/SHM metadata",
    ]);
    expect(() =>
      assertStorageHardeningForExecution(paths, env)
    ).toThrow("Real execution requires hardened local storage");
  });

  it("does not block real execution for clean SQLite storage paths", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-hardening-clean-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };

    const env = {
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
    };
    expect(storageHardeningBlockersForExecution(paths, env)).toEqual([]);
    expect(() =>
      assertStorageHardeningForExecution(paths, env)
    ).not.toThrow();
  });

  it("blocks real execution when SQLite storage is not encrypted", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-hardening-no-key-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };

    expect(storageHardeningBlockersForExecution(paths, { SWEEP_DUST_STORAGE_KIND: "sqlite" })).toEqual([
      "Real execution requires encrypted local storage",
    ]);
    expect(() =>
      assertStorageHardeningForExecution(paths, { SWEEP_DUST_STORAGE_KIND: "sqlite" })
    ).toThrow("Real execution requires hardened local storage");
  });

  it("rejects unsafe wallet ids before writing sqlite job updates", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    const jobStore = createPersistentJobStore(paths, { SWEEP_DUST_STORAGE_KIND: "sqlite" });
    jobStore.create({
      sweepId: "sweep-1",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });

    expect(() =>
      jobStore.update("sweep-1", {
        quoteIds: ["quote 1"],
        pollingIds: ["poll-1"],
      }),
    ).toThrow("Unsafe persisted MetaMask Agent Wallet id");
    expect(() =>
      jobStore.update("sweep-1", {
        quoteIds: ["quote;1"],
        pollingIds: ["poll-1"],
      }),
    ).toThrow("Unsafe persisted MetaMask Agent Wallet id");
    expect(() =>
      jobStore.update("sweep-1", {
        quoteIds: ["quote-1"],
        pollingIds: ["poll/1"],
      }),
    ).toThrow("Unsafe persisted MetaMask Agent Wallet id");
    expect(jobStore.get("sweep-1")).toMatchObject({
      quoteIds: [],
      pollingIds: [],
    });
  });

  it("applies canonical persisted-job bounds to sqlite writes", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-sqlite-bounds-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    const jobStore = createPersistentJobStore(paths, { SWEEP_DUST_STORAGE_KIND: "sqlite" });
    jobStore.create({
      sweepId: "sweep-bounded",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });

    expect(() => jobStore.update("sweep-bounded", {
      quoteIds: Array.from({ length: 513 }, (_, index) => `quote-${index}`),
    })).toThrow("Unsafe persisted MetaMask Agent Wallet id");
    expect(() => jobStore.update("sweep-bounded", {
      errors: ["x".repeat(513)],
    })).toThrow("persisted state is invalid");
    expect(jobStore.get("sweep-bounded")).toMatchObject({
      quoteIds: [],
      errors: [],
    });
  });

  it("fails closed when storage kind is unsupported", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
    };
    const env = { SWEEP_DUST_STORAGE_KIND: "postgres" };

    expect(() => createPersistentJobStore(paths, env)).toThrow("Unsupported SWEEP_DUST_STORAGE_KIND");
    expect(() => createPersistentStatusStore(paths, env)).toThrow("Unsupported SWEEP_DUST_STORAGE_KIND");
    expect(() => readPersistentAuditEvents(paths, "sweep-1", env)).toThrow("Unsupported SWEEP_DUST_STORAGE_KIND");
  });

  it("uses encrypted atomic state when a local state encryption key is configured", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-encrypted-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
    };
    const env = { SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123" };

    const jobStore = createPersistentJobStore(paths, env);
    const statusStore = createPersistentStatusStore(paths, env);

    jobStore.create({
      sweepId: "sweep-secret",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    statusStore.addEvent("sweep-secret", "executing", "Executing");

    expect(readFileSync(paths.statePath, "utf8")).not.toContain("sweep-secret");
    expect(readPersistentAuditEvents(paths, "sweep-secret", env)).toEqual([
      expect.objectContaining({ sweepId: "sweep-secret", type: "executing" }),
    ]);
    expect(createPersistentJobStore(paths, env).get("sweep-secret")).toMatchObject({
      sweepId: "sweep-secret",
    });
  });

  it("encrypts sensitive SQLite job and audit payload fields when a local state encryption key is configured", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-sqlite-encrypted-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    const env = {
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
    };

    const jobStore = createPersistentJobStore(paths, env);
    const statusStore = createPersistentStatusStore(paths, env);
    const transactionHash = `0x${"1".repeat(64)}` as `0x${string}`;
    jobStore.create({
      sweepId: "sweep-1",
      mode: "execute",
      idempotencyKey: "attempt-1",
      previewIntentHash: "a".repeat(64),
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("sweep-1", {
      quoteIds: ["quote-secret-1"],
      pollingIds: ["poll-secret-1"],
      transactionHashes: [transactionHash],
      errors: ["provider-secret-error"],
    });
    statusStore.addEvent("sweep-1", "executing", "Executing", {
      raw: "raw-secret-output",
      quoteId: "quote-secret-1",
    });

    const sqliteRaw = [
      readFileSync(paths.sqlitePath, "utf8"),
      existsSync(`${paths.sqlitePath}-wal`) ? readFileSync(`${paths.sqlitePath}-wal`, "utf8") : "",
    ].join("\n");
    expect(sqliteRaw).not.toContain("quote-secret-1");
    expect(sqliteRaw).not.toContain("poll-secret-1");
    expect(sqliteRaw).not.toContain("provider-secret-error");
    expect(sqliteRaw).not.toContain("raw-secret-output");

    expect(createPersistentJobStore(paths, env).get("sweep-1")).toMatchObject({
      quoteIds: ["quote-secret-1"],
      pollingIds: ["poll-secret-1"],
      transactionHashes: [transactionHash],
      errors: ["provider-secret-error"],
    });
    expect(readPersistentAuditEvents(paths, "sweep-1", env)).toEqual([
      expect.objectContaining({
        metadata: {
          raw: "raw-secret-output",
          quoteId: "quote-secret-1",
        },
      }),
    ]);
  });

  it("encrypts sensitive legacy JSONL job and audit payload fields when a local state encryption key is configured", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-jsonl-encrypted-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
    };
    const env = {
      SWEEP_DUST_STORAGE_KIND: "jsonl",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
    };

    const jobStore = createPersistentJobStore(paths, env);
    const statusStore = createPersistentStatusStore(paths, env);
    jobStore.create({
      sweepId: "sweep-1",
      mode: "execute",
      idempotencyKey: "attempt-1",
      previewIntentHash: "a".repeat(64),
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });
    jobStore.update("sweep-1", {
      quoteIds: ["quote-secret-1"],
      pollingIds: ["poll-secret-1"],
      errors: ["provider-secret-error"],
    });
    statusStore.addEvent("sweep-1", "executing", "Executing", {
      raw: "raw-secret-output",
      quoteId: "quote-secret-1",
    });

    const rawLogs = `${readFileSync(paths.jobLogPath, "utf8")}\n${readFileSync(paths.auditLogPath, "utf8")}`;
    expect(rawLogs).not.toContain("quote-secret-1");
    expect(rawLogs).not.toContain("poll-secret-1");
    expect(rawLogs).not.toContain("provider-secret-error");
    expect(rawLogs).not.toContain("raw-secret-output");

    expect(createPersistentJobStore(paths, env).get("sweep-1")).toMatchObject({
      quoteIds: ["quote-secret-1"],
      pollingIds: ["poll-secret-1"],
      errors: ["provider-secret-error"],
    });
    expect(readPersistentAuditEvents(paths, "sweep-1", env)).toEqual([
      expect.objectContaining({
        metadata: {
          raw: "raw-secret-output",
          quoteId: "quote-secret-1",
        },
      }),
    ]);
  });

  it("fails closed when encrypted legacy JSONL payload fields are read without the configured key", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-jsonl-missing-key-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
    };
    const encryptedEnv = {
      SWEEP_DUST_STORAGE_KIND: "jsonl",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
    };
    createPersistentJobStore(paths, encryptedEnv).create({
      sweepId: "sweep-1",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });

    expect(() =>
      createPersistentJobStore(paths, { SWEEP_DUST_STORAGE_KIND: "jsonl" }).get("sweep-1"),
    ).toThrow("JSONL payload is encrypted");
  });

  it("fails closed when encrypted SQLite payload fields are read without the configured key", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-sqlite-missing-key-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
      sqlitePath: join(dir, "state.sqlite"),
    };
    const encryptedEnv = {
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
    };
    createPersistentJobStore(paths, encryptedEnv).create({
      sweepId: "sweep-1",
      mode: "execute",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });

    expect(() =>
      createPersistentJobStore(paths, { SWEEP_DUST_STORAGE_KIND: "sqlite" }).get("sweep-1"),
    ).toThrow("SQLite payload is encrypted");
  });

  it("rejects weak local state encryption keys", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-persistent-weak-key-"));
    const paths = {
      statePath: join(dir, "state.json"),
      jobLogPath: join(dir, "jobs.jsonl"),
      auditLogPath: join(dir, "audit.jsonl"),
    };
    const env = { SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "short" };

    expect(() => createPersistentJobStore(paths, env)).toThrow(
      "SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY must be at least 16 characters",
    );
    expect(() => createPersistentStatusStore(paths, env)).toThrow(
      "SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY must be at least 16 characters",
    );
    expect(() => readPersistentAuditEvents(paths, "sweep-1", env)).toThrow(
      "SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY must be at least 16 characters",
    );
  });
});

function malformedEncryptedEnvelope(format: string): object {
  return {
    version: 1,
    format,
    encryption: {},
    ciphertext: "malformed",
  };
}
