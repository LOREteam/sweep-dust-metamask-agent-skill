import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { storageHardeningBlockersForExecution } from "../src/storage/persistentStores.js";
import {
  inspectStorageCapacity,
  minimumFreeStorageBytesForExecution,
  storageCapacityBlocker,
} from "../src/storage/storageCapacity.js";

describe("storage capacity", () => {
  it("reports bounded capacity metadata without exposing a path", () => {
    const directory = mkdtempSync(join(tmpdir(), "sweep-storage-capacity-"));
    const sqlitePath = join(directory, "state.sqlite");
    writeFileSync(sqlitePath, "sqlite-placeholder", "utf8");

    const report = inspectStorageCapacity(sqlitePath);

    expect(report.status).not.toBe("unavailable");
    expect(report.minimumFreeBytes).toBe(minimumFreeStorageBytesForExecution);
    expect(report.databaseBytes).toBeGreaterThan(0);
    expect(JSON.stringify(report)).not.toContain(directory);
  });

  it("returns stable blockers for low or unverifiable free space", () => {
    expect(storageCapacityBlocker({
      status: "block",
      minimumFreeBytes: minimumFreeStorageBytesForExecution,
      availableBytes: minimumFreeStorageBytesForExecution - 1,
    })).toBe("Real execution requires at least 128 MiB of free local storage");
    expect(storageCapacityBlocker({
      status: "unavailable",
      minimumFreeBytes: minimumFreeStorageBytesForExecution,
    })).toBe("Real execution requires verifying free local storage capacity");
  });

  it("adds a low-space blocker to the real-execution storage gate", () => {
    const directory = mkdtempSync(join(tmpdir(), "sweep-storage-capacity-gate-"));
    const paths = {
      statePath: join(directory, "state.json"),
      jobLogPath: join(directory, "jobs.jsonl"),
      auditLogPath: join(directory, "audit.jsonl"),
      sqlitePath: join(directory, "state.sqlite"),
    };

    const blockers = storageHardeningBlockersForExecution(paths, {
      SWEEP_DUST_STORAGE_KIND: "sqlite",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "storage-capacity-test-key-1234567890",
    }, {
      status: "block",
      minimumFreeBytes: minimumFreeStorageBytesForExecution,
      availableBytes: 1,
    });

    expect(blockers).toEqual(["Real execution requires at least 128 MiB of free local storage"]);
  });
});
