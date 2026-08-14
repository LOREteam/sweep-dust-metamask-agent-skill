import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { localStateOptionsFromEnv } from "../src/storage/localState.js";
import {
  pruneSqliteStorage,
  SqliteStatusStore,
  SqliteSweepJobStore,
  verifySqliteBackup,
} from "../src/storage/sqliteStores.js";

const env = {
  SWEEP_DUST_STORAGE_KIND: "sqlite",
  SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "prune-local-state-key-123",
};

describe("replay-safe SQLite prune", () => {
  it("dry-runs, applies only terminal unleased candidates, and preserves replay tombstones", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-prune-"));
    const sqlitePath = join(dir, "state.sqlite");
    const backupPath = join(dir, "backup", "pre-prune.sqlite");
    const options = localStateOptionsFromEnv(env);
    let now = 1_000;
    const jobs = new SqliteSweepJobStore(sqlitePath, () => now, options);
    const audit = new SqliteStatusStore(sqlitePath, () => now, options);

    createTerminalJob(jobs, "old-terminal", "old-idempotency", "a".repeat(64), "completed");
    audit.addEvent("old-terminal", "completed", "Terminal job completed");
    now = 9_900;
    createTerminalJob(jobs, "new-terminal", "new-idempotency", "b".repeat(64), "failed");
    now = 1_100;
    jobs.create(jobInput("leased-terminal", "leased-idempotency", "c".repeat(64)));
    expect(jobs.acquireExecutionLease({
      sweepId: "leased-terminal",
      ownerToken: "l".repeat(43),
      nowUnixSeconds: now,
      ttlSeconds: 300,
    })).toBe(true);
    jobs.update("leased-terminal", { status: "cancelled" });
    jobs.close();
    audit.close();

    const policy = {
      nowUnixSeconds: 10_000,
      olderThanSeconds: 86_400,
      retainTerminalCount: 1,
      maxDeleteCount: 100,
    };
    // Use a larger artificial now so the old rows cross the mandatory one-day threshold.
    const effectivePolicy = { ...policy, nowUnixSeconds: 100_000 };
    const planned = await pruneSqliteStorage(sqlitePath, effectivePolicy, options);
    expect(planned).toMatchObject({
      status: "planned",
      eligibleJobCount: 1,
      selectedJobCount: 1,
      deletedJobCount: 0,
      backupVerified: false,
    });

    const applied = await pruneSqliteStorage(sqlitePath, {
      ...effectivePolicy,
      apply: true,
      backupPath,
    }, options);
    expect(applied).toEqual({
      ok: true,
      status: "applied",
      eligibleJobCount: 1,
      selectedJobCount: 1,
      deletedJobCount: 1,
      deletedAuditEventCount: 1,
      replayTombstoneCount: 1,
      backupVerified: true,
      vacuumRecommended: true,
    });
    expect(verifySqliteBackup(backupPath, options)).toMatchObject({ jobCount: 3, auditEventCount: 1 });

    const reopened = new SqliteSweepJobStore(sqlitePath, () => 100_001, options);
    expect(reopened.get("old-terminal")).toBeUndefined();
    expect(reopened.get("new-terminal")).toBeDefined();
    expect(reopened.get("leased-terminal")).toBeDefined();
    let replayFailure: unknown;
    try {
      reopened.reserveExecution(jobInput("replayed-job", "old-idempotency", "a".repeat(64)));
    } catch (error) {
      replayFailure = error;
    }
    expect(replayFailure).toMatchObject({ code: "PREVIEW_INTENT_REPLAYED" });
    reopened.close();

    const raw = openRaw(sqlitePath);
    const tombstone = raw.prepare("select * from sweep_replay_tombstones").get();
    expect(Object.values(tombstone)).not.toContain("old-terminal");
    expect(Object.values(tombstone)).not.toContain("old-idempotency");
    expect(Object.values(tombstone)).not.toContain("a".repeat(64));
    raw.close();
  });

  it("requires a verified backup for apply and enforces the bounded delete limit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-prune-bounded-"));
    const sqlitePath = join(dir, "state.sqlite");
    const options = localStateOptionsFromEnv(env);
    let now = 1_000;
    const jobs = new SqliteSweepJobStore(sqlitePath, () => now, options);
    createTerminalJob(jobs, "old-1", "idempotency-1", "1".repeat(64), "completed");
    now += 1;
    createTerminalJob(jobs, "old-2", "idempotency-2", "2".repeat(64), "failed");
    jobs.close();
    new SqliteStatusStore(sqlitePath, () => now, options).close();
    const policy = {
      nowUnixSeconds: 100_000,
      olderThanSeconds: 86_400,
      retainTerminalCount: 0,
      maxDeleteCount: 1,
      apply: true,
    };

    await expect(pruneSqliteStorage(sqlitePath, policy, options)).rejects.toThrow(
      "requires a new verified backup path",
    );
    const applied = await pruneSqliteStorage(sqlitePath, {
      ...policy,
      backupPath: join(dir, "backup", "pre-prune.sqlite"),
    }, options);
    expect(applied).toMatchObject({
      eligibleJobCount: 2,
      selectedJobCount: 1,
      deletedJobCount: 1,
      replayTombstoneCount: 1,
    });
  });
});

function createTerminalJob(
  jobs: SqliteSweepJobStore,
  sweepId: string,
  idempotencyKey: string,
  previewIntentHash: string,
  status: "completed" | "failed" | "cancelled",
): void {
  jobs.create(jobInput(sweepId, idempotencyKey, previewIntentHash));
  jobs.update(sweepId, { status });
}

function jobInput(sweepId: string, idempotencyKey: string, previewIntentHash: string) {
  return {
    sweepId,
    mode: "execute" as const,
    idempotencyKey,
    previewIntentHash,
    tokenRegistryHash: "f".repeat(64),
    userAccount: "pending" as const,
    sourceChainIds: [8453],
    destinationChainId: 8453,
    destinationSymbol: "ETH",
  };
}

function openRaw(path: string) {
  const sqlite = createRequire(import.meta.url)("node:sqlite") as {
    DatabaseSync: new (path: string) => {
      prepare(sql: string): { get(): Record<string, unknown> };
      close(): void;
    };
  };
  return new sqlite.DatabaseSync(path);
}
