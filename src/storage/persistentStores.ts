import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { AtomicFileSweepJobStore, FileSweepJobStore, type SweepJobStore } from "../jobs/sweepJobStore.js";
import { SweepDustError } from "../domain/errors.js";
import {
  AtomicFileStatusStore,
  FileStatusStore,
  readAtomicAuditEvents,
  readAuditEvents,
} from "../status/fileStatusStore.js";
import type { AuditEvent } from "../domain/types.js";
import type { StatusStore } from "../status/statusStore.js";
import { localStateOptionsFromEnv } from "./localState.js";
import {
  inspectStorageCapacity,
  storageCapacityBlocker,
  type StorageCapacityReport,
} from "./storageCapacity.js";
import { readSqliteAuditEvents, SqliteStatusStore, SqliteSweepJobStore } from "./sqliteStores.js";
import { buildStorageHardeningReport } from "./storageHardening.js";
import {
  assertOwnedDedicatedStateRoot,
  inspectPrivateLocalDirectorySecurity,
} from "./privateLocalPath.js";

export interface PersistentStorePaths {
  statePath: string;
  jobLogPath: string;
  auditLogPath: string;
  sqlitePath?: string;
}

export type PersistentStorageKind = "atomic-state" | "jsonl" | "sqlite";

export function createPersistentJobStore(paths: PersistentStorePaths, env: NodeJS.ProcessEnv = process.env): SweepJobStore {
  const kind = persistentStorageKind(env);
  if (kind === "jsonl") {
    assertPersistentStoreRoot(paths, paths.jobLogPath);
    return new FileSweepJobStore(paths.jobLogPath, undefined, localStateOptionsFromEnv(env));
  }
  if (kind === "sqlite") {
    const configuredSqlitePath = sqlitePath(paths, env);
    assertPersistentStoreRoot(paths, configuredSqlitePath);
    return new SqliteSweepJobStore(configuredSqlitePath, undefined, localStateOptionsFromEnv(env));
  }
  assertPersistentStoreRoot(paths, paths.statePath);
  return new AtomicFileSweepJobStore(paths.statePath, undefined, localStateOptionsFromEnv(env));
}

export function createPersistentStatusStore(paths: PersistentStorePaths, env: NodeJS.ProcessEnv = process.env): StatusStore {
  const kind = persistentStorageKind(env);
  if (kind === "jsonl") {
    assertPersistentStoreRoot(paths, paths.auditLogPath);
    return new FileStatusStore(paths.auditLogPath, undefined, localStateOptionsFromEnv(env));
  }
  if (kind === "sqlite") {
    const configuredSqlitePath = sqlitePath(paths, env);
    assertPersistentStoreRoot(paths, configuredSqlitePath);
    return new SqliteStatusStore(configuredSqlitePath, undefined, localStateOptionsFromEnv(env));
  }
  assertPersistentStoreRoot(paths, paths.statePath);
  return new AtomicFileStatusStore(paths.statePath, undefined, localStateOptionsFromEnv(env));
}

function assertPersistentStoreRoot(paths: PersistentStorePaths, targetPath: string): void {
  const targetDirectory = resolve(dirname(targetPath));
  const configuredSqlitePath = paths.sqlitePath;
  const candidatePaths = [
    targetPath,
    paths.statePath,
    `${paths.statePath}.bak`,
    `${paths.statePath}.lock`,
    paths.jobLogPath,
    paths.auditLogPath,
    configuredSqlitePath,
    configuredSqlitePath ? `${configuredSqlitePath}-wal` : undefined,
    configuredSqlitePath ? `${configuredSqlitePath}-shm` : undefined,
  ];
  const reviewedLegacyArtifacts = [...new Set(candidatePaths
    .filter((path): path is string => path !== undefined)
    .map((path) => resolve(path))
    .filter((path) => dirname(path) === targetDirectory && existsSync(path)))];
  assertOwnedDedicatedStateRoot(targetDirectory, { legacyArtifactPaths: reviewedLegacyArtifacts });
}

export function readPersistentAuditEvents(
  paths: PersistentStorePaths,
  sweepId?: string,
  env: NodeJS.ProcessEnv = process.env,
): AuditEvent[] {
  const kind = persistentStorageKind(env);
  if (kind === "jsonl") {
    return readAuditEvents(paths.auditLogPath, sweepId, localStateOptionsFromEnv(env));
  }
  if (kind === "sqlite") {
    return readSqliteAuditEvents(sqlitePath(paths, env), sweepId, localStateOptionsFromEnv(env));
  }
  return readAtomicAuditEvents(paths.statePath, sweepId, localStateOptionsFromEnv(env));
}

export function useLegacyJsonlStorage(env: NodeJS.ProcessEnv = process.env): boolean {
  return persistentStorageKind(env) === "jsonl";
}

export function persistentStorageKind(env: NodeJS.ProcessEnv = process.env): PersistentStorageKind {
  const raw = (env["SWEEP_DUST_STORAGE_KIND"] ?? "").trim().toLowerCase();
  if (!raw || raw === "atomic-state") {
    return "atomic-state";
  }
  if (raw === "jsonl") {
    return "jsonl";
  }
  if (raw === "sqlite") {
    return "sqlite";
  }
  throw new Error(`Unsupported SWEEP_DUST_STORAGE_KIND: ${raw}`);
}

export function assertSqliteStorageForExecution(env: NodeJS.ProcessEnv = process.env): void {
  const kind = persistentStorageKind(env);
  if (kind !== "sqlite") {
    throw new SweepDustError(
      "Real execution requires SWEEP_DUST_STORAGE_KIND=sqlite",
      "INVARIANT_FAILED",
      { storageKind: kind },
    );
  }
}

export function storageHardeningBlockersForExecution(
  paths: PersistentStorePaths,
  env: NodeJS.ProcessEnv = process.env,
  capacityReport?: StorageCapacityReport,
): string[] {
  const encryptionConfigured = Boolean(localStateOptionsFromEnv(env).encryptionKey);
  const configuredSqlitePath = sqlitePath(paths, env);
  const hardening = buildStorageHardeningReport({
    statePath: paths.statePath,
    jobLogPath: paths.jobLogPath,
    auditLogPath: paths.auditLogPath,
    sqlitePath: configuredSqlitePath,
  }, encryptionConfigured);
  const blockers: string[] = [];
  const plaintextCount = [
    hardening.atomicState,
    hardening.atomicBackup,
    hardening.legacyJobLog,
    hardening.legacyAuditLog,
  ].filter((state) => state === "plaintext").length;
  const unreadableCount = [
    hardening.atomicState,
    hardening.atomicBackup,
    hardening.legacyJobLog,
    hardening.legacyAuditLog,
  ].filter((state) => state === "unreadable").length;

  if (!encryptionConfigured) {
    blockers.push("Real execution requires encrypted local storage");
  }
  if (plaintextCount > 0) {
    blockers.push("Real execution requires migrating plaintext storage artifacts with storage:migrate");
  }
  if (unreadableCount > 0) {
    blockers.push("Real execution requires manual review of unreadable storage artifacts");
  }
  if (hardening.atomicLockPresent) {
    blockers.push("Real execution requires resolving the atomic state lock file");
  }
  if (hardening.atomicCorruptArtifactCount > 0) {
    blockers.push("Real execution requires manual review of corrupt atomic state artifacts");
  }
  if (hardening.sqliteJournalPresent || hardening.sqliteMasterJournalPresent) {
    blockers.push("Real execution requires manual review of SQLite rollback journal metadata");
  }
  if ((hardening.sqliteWalPresent || hardening.sqliteShmPresent) && !existsSync(configuredSqlitePath)) {
    blockers.push("Real execution requires manual review of orphaned SQLite WAL/SHM metadata");
  }
  if (hardening.sqliteLockPresent || hardening.sqliteIndexArtifactCount > 0) {
    blockers.push("Real execution requires manual review of SQLite sidecar lock/index metadata");
  }
  if (hardening.sqliteCorruptArtifactCount > 0) {
    blockers.push("Real execution requires manual review of corrupt SQLite storage artifacts");
  }
  if (existsSync(configuredSqlitePath)) {
    const privatePermissions = inspectPrivateLocalDirectorySecurity(dirname(configuredSqlitePath));
    if (privatePermissions === "fail" || privatePermissions === "unavailable") {
      blockers.push("Real execution requires verified private permissions on the SQLite storage directory");
    }
  }
  const capacityBlocker = storageCapacityBlocker(
    capacityReport ?? inspectStorageCapacity(configuredSqlitePath),
  );
  if (capacityBlocker) {
    blockers.push(capacityBlocker);
  }
  return blockers;
}

export function assertStorageHardeningForExecution(
  paths: PersistentStorePaths,
  env: NodeJS.ProcessEnv = process.env,
  capacityReport?: StorageCapacityReport,
): void {
  const blockers = storageHardeningBlockersForExecution(paths, env, capacityReport);
  if (blockers.length > 0) {
    throw new SweepDustError("Real execution requires hardened local storage", "INVARIANT_FAILED", {
      blockers,
    });
  }
}

export function sqlitePath(paths: PersistentStorePaths, env: NodeJS.ProcessEnv = process.env): string {
  return paths.sqlitePath ?? env["SWEEP_DUST_SQLITE_PATH"] ?? ".sweep-dust/state.sqlite";
}
