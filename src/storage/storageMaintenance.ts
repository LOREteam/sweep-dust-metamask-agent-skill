import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";

import { SweepDustError } from "../domain/errors.js";
import { readBoundedUtf8File } from "./boundedFile.js";
import { isEncryptedJsonEnvelope, serializeMaybeEncryptedJson } from "./encryptedJson.js";
import { encryptLocalStateFileInPlace, localStateOptionsFromEnv } from "./localState.js";
import {
  hardenPrivateLocalPath,
  inspectPrivateLocalDirectorySecurity,
  assertOwnedDedicatedStateRoot,
  type PrivateLocalPathKind,
  type PrivateLocalPathSecurityState,
} from "./privateLocalPath.js";
import {
  buildStorageHardeningReport,
  maxLegacyStorageArtifactBytes,
  type StorageHardeningPaths,
} from "./storageHardening.js";

export interface StorageMaintenanceOptions {
  apply?: boolean;
  checkpointSqlite?: boolean;
  hardenPrivateAcl?: boolean;
  sqliteDatabaseFactory?: SqliteDatabaseFactory;
  privatePathHardener?: (path: string, kind: PrivateLocalPathKind) => void;
  privatePathInspector?: (path: string) => PrivateLocalPathSecurityState;
}

export interface StorageMaintenanceAction {
  id: string;
  status: "planned" | "applied" | "skipped" | "blocked";
  artifact:
    | "atomic-state"
    | "atomic-backup"
    | "atomic-lock"
    | "legacy-job-log"
    | "legacy-audit-log"
    | "corrupt-artifacts"
    | "sqlite-corrupt-artifacts"
    | "sqlite-metadata"
    | "private-acl";
  message: string;
  count?: number;
}

export interface StorageMaintenanceReport {
  ok: boolean;
  apply: boolean;
  encryptionConfigured: boolean;
  actions: StorageMaintenanceAction[];
}

export type SqliteDatabase = {
  exec(sql: string): void;
  close(): void;
};

export type SqliteDatabaseFactory = (path: string) => SqliteDatabase;

const jsonlJobPayloadFormat = "sweep-dust-jsonl-job";
const jsonlAuditPayloadFormat = "sweep-dust-jsonl-audit";
const require = createRequire(import.meta.url);

export function runStorageMaintenance(
  paths: StorageHardeningPaths,
  env: NodeJS.ProcessEnv = process.env,
  options: StorageMaintenanceOptions = {},
): StorageMaintenanceReport {
  assertValidStorageMaintenancePaths(paths);
  const apply = options.apply === true;
  const stateOptions = localStateOptionsFromEnv(env);
  const encryptionConfigured = Boolean(stateOptions.encryptionKey);
  const hardening = buildStorageHardeningReport(paths, encryptionConfigured);
  const actions: StorageMaintenanceAction[] = [];
  const encryptionKey = stateOptions.encryptionKey;

  if (!encryptionKey) {
    actions.push(...missingEncryptionKeyActions(paths, hardening));
  } else {
    actions.push(migrateAtomicState(paths.statePath, hardening.atomicState, apply, encryptionKey));
    actions.push(migrateAtomicBackup(paths.statePath, hardening.atomicBackup, apply, encryptionKey));
    actions.push(migrateJsonlArtifact(
      paths.jobLogPath,
      "legacy-job-log",
      jsonlJobPayloadFormat,
      hardening.legacyJobLog,
      apply,
      encryptionKey,
    ));
    actions.push(migrateJsonlArtifact(
      paths.auditLogPath,
      "legacy-audit-log",
      jsonlAuditPayloadFormat,
      hardening.legacyAuditLog,
      apply,
      encryptionKey,
    ));
  }

  if (hardening.atomicCorruptArtifactCount > 0) {
    actions.push({
      id: "storage-maintenance-corrupt-artifacts-inventory",
      status: "blocked",
      artifact: "corrupt-artifacts",
      count: hardening.atomicCorruptArtifactCount,
      message: "Corrupt atomic artifacts require manual review; maintenance does not read, encrypt, move, or delete them automatically.",
    });
  }

  if (hardening.atomicLockPresent) {
    actions.push({
      id: "storage-maintenance-atomic-lock-inventory",
      status: "blocked",
      artifact: "atomic-lock",
      count: 1,
      message: "Atomic state lock file is present; stop other backend processes and review the lock before live execute.",
    });
  }

  if (hardening.sqliteCorruptArtifactCount > 0) {
    actions.push({
      id: "storage-maintenance-sqlite-corrupt-artifacts-inventory",
      status: "blocked",
      artifact: "sqlite-corrupt-artifacts",
      count: hardening.sqliteCorruptArtifactCount,
      message: "Corrupt SQLite artifacts require manual review; maintenance does not read, encrypt, move, or delete them automatically.",
    });
  }

  if (
    hardening.sqliteWalPresent ||
    hardening.sqliteShmPresent ||
    hardening.sqliteJournalPresent ||
    hardening.sqliteMasterJournalPresent ||
    hardening.sqliteLockPresent ||
    hardening.sqliteIndexArtifactCount > 0 ||
    options.checkpointSqlite === true
  ) {
    actions.push(sqliteMetadataAction(
      paths.sqlitePath,
      hardening.sqliteWalPresent,
      hardening.sqliteShmPresent,
      hardening.sqliteJournalPresent,
      hardening.sqliteMasterJournalPresent,
      hardening.sqliteLockPresent,
      hardening.sqliteIndexArtifactCount,
      apply,
      options.checkpointSqlite === true,
      options.sqliteDatabaseFactory ?? defaultSqliteDatabaseFactory,
    ));
  }

  if (options.hardenPrivateAcl === true) {
    actions.push(privateAclAction(
      paths.sqlitePath,
      apply,
      options.privatePathInspector ?? inspectPrivateLocalDirectorySecurity,
      options.privatePathHardener ?? hardenPrivateLocalPath,
    ));
  }

  return {
    ok: actions.every((action) => action.status !== "blocked"),
    apply,
    encryptionConfigured,
    actions,
  };
}

function privateAclAction(
  sqlitePath: string,
  apply: boolean,
  inspect: (path: string) => PrivateLocalPathSecurityState,
  harden: (path: string, kind: PrivateLocalPathKind) => void,
): StorageMaintenanceAction {
  const storageDirectory = dirname(sqlitePath);
  if (!existsSync(storageDirectory)) {
    return {
      id: "storage-maintenance-private-acl",
      status: "skipped",
      artifact: "private-acl",
      message: "Private storage directory does not exist; runtime creation will apply private permissions.",
    };
  }
  try {
    assertOwnedDedicatedStateRoot(storageDirectory);
  } catch {
    return {
      id: "storage-maintenance-private-acl",
      status: "blocked",
      artifact: "private-acl",
      message: "Private storage ACL requires an owned dedicated Sweep Dust state directory.",
    };
  }
  const currentState = inspect(storageDirectory);
  if (currentState === "pass") {
    return {
      id: "storage-maintenance-private-acl",
      status: "skipped",
      artifact: "private-acl",
      message: "Private storage directory permissions are already verified.",
    };
  }
  if (!apply) {
    return {
      id: "storage-maintenance-private-acl",
      status: "planned",
      artifact: "private-acl",
      message: "Private storage ACL will be restricted and verified when --apply is used.",
    };
  }
  try {
    harden(storageDirectory, "directory");
    if (inspect(storageDirectory) !== "pass") {
      throw new Error("ACL verification failed");
    }
    return {
      id: "storage-maintenance-private-acl",
      status: "applied",
      artifact: "private-acl",
      message: "Private storage directory permissions were restricted and verified.",
    };
  } catch {
    return {
      id: "storage-maintenance-private-acl",
      status: "blocked",
      artifact: "private-acl",
      message: "Private storage ACL could not be restricted and verified under the current Windows account.",
    };
  }
}

function sqliteMetadataAction(
  sqlitePath: string,
  walPresent: boolean,
  shmPresent: boolean,
  journalPresent: boolean,
  masterJournalPresent: boolean,
  lockPresent: boolean,
  indexArtifactCount: number,
  apply: boolean,
  checkpointSqlite: boolean,
  sqliteDatabaseFactory: SqliteDatabaseFactory,
): StorageMaintenanceAction {
  const count = Number(walPresent) +
    Number(shmPresent) +
    Number(journalPresent) +
    Number(masterJournalPresent) +
    Number(lockPresent) +
    indexArtifactCount;
  if (count === 0) {
    return {
      id: "storage-maintenance-sqlite-metadata-checkpoint",
      status: "skipped",
      artifact: "sqlite-metadata",
      count,
      message: "No SQLite WAL/SHM/journal metadata files are present.",
    };
  }

  if (journalPresent || masterJournalPresent || lockPresent || indexArtifactCount > 0) {
    return {
      id: "storage-maintenance-sqlite-metadata-inventory",
      status: "blocked",
      artifact: "sqlite-metadata",
      count,
      message: lockPresent || indexArtifactCount > 0
        ? "SQLite sidecar lock/index metadata is not app-encrypted and requires manual review; maintenance will not read, checkpoint, move, or delete it automatically."
        : journalPresent || masterJournalPresent
        ? "SQLite rollback journal metadata is not app-encrypted and requires manual review; maintenance will not read, checkpoint, move, or delete it automatically."
        : "SQLite metadata requires manual review.",
    };
  }

  if (!existsSync(sqlitePath)) {
    return {
      id: "storage-maintenance-sqlite-metadata-checkpoint",
      status: "blocked",
      artifact: "sqlite-metadata",
      count,
      message: "SQLite WAL/SHM metadata is present but the SQLite database file is missing; maintenance will not create a database for cleanup.",
    };
  }

  if (!checkpointSqlite) {
    return {
      id: "storage-maintenance-sqlite-metadata-inventory",
      status: "skipped",
      artifact: "sqlite-metadata",
      count,
      message: "SQLite WAL/SHM metadata beside the configured database is diagnostic; use --checkpoint-sqlite only for an explicit checkpoint.",
    };
  }

  if (!apply) {
    return {
      id: "storage-maintenance-sqlite-metadata-checkpoint",
      status: "planned",
      artifact: "sqlite-metadata",
      count,
      message: "SQLite WAL checkpoint will be requested with PRAGMA wal_checkpoint(TRUNCATE) when --apply is used.",
    };
  }

  const db = sqliteDatabaseFactory(sqlitePath);
  try {
    db.exec("pragma wal_checkpoint(truncate)");
  } finally {
    db.close();
  }

  return {
    id: "storage-maintenance-sqlite-metadata-checkpoint",
    status: "applied",
    artifact: "sqlite-metadata",
    count,
    message: "SQLite WAL checkpoint was requested with PRAGMA wal_checkpoint(TRUNCATE).",
  };
}

function defaultSqliteDatabaseFactory(path: string): SqliteDatabase {
  let sqlite: { DatabaseSync: new (path: string) => SqliteDatabase };
  try {
    sqlite = require("node:sqlite") as { DatabaseSync: new (path: string) => SqliteDatabase };
  } catch {
    throw new SweepDustError(
      "SQLite WAL checkpoint requires a Node.js runtime with node:sqlite support",
      "INVARIANT_FAILED",
      {
        nextAction: "run-storage-maintenance-with-node-24-or-newer",
        storageKind: "sqlite",
      },
    );
  }
  return new sqlite.DatabaseSync(path);
}

function missingEncryptionKeyActions(
  paths: StorageHardeningPaths,
  hardening: ReturnType<typeof buildStorageHardeningReport>,
): StorageMaintenanceAction[] {
  const plaintextActions: StorageMaintenanceAction[] = [];
  if (hardening.atomicState === "plaintext") {
    plaintextActions.push(missingEncryptionKeyArtifactAction("atomic-state"));
  }
  if (hardening.atomicBackup === "plaintext") {
    plaintextActions.push(missingEncryptionKeyArtifactAction("atomic-backup"));
  }
  if (hardening.legacyJobLog === "plaintext") {
    plaintextActions.push(missingEncryptionKeyArtifactAction(
      "legacy-job-log",
      countNonEmptyLines(paths.jobLogPath),
    ));
  }
  if (hardening.legacyAuditLog === "plaintext") {
    plaintextActions.push(missingEncryptionKeyArtifactAction(
      "legacy-audit-log",
      countNonEmptyLines(paths.auditLogPath),
    ));
  }

  if (plaintextActions.length > 0) {
    return plaintextActions;
  }

  return [{
    id: "storage-maintenance-encryption-key-required",
    status: "skipped",
    artifact: "atomic-state",
    count: 0,
    message: "No readable plaintext storage artifacts need migration; set SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY before applying future migrations.",
  }];
}

function missingEncryptionKeyArtifactAction(
  artifact: "atomic-state" | "atomic-backup" | "legacy-job-log" | "legacy-audit-log",
  count?: number,
): StorageMaintenanceAction {
  return {
    id: "storage-maintenance-encryption-key-required",
    status: "blocked",
    artifact,
    ...(count === undefined ? {} : { count }),
    message: "Set SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY before migrating this plaintext storage artifact.",
  };
}

function migrateAtomicState(
  statePath: string,
  state: string,
  apply: boolean,
  encryptionKey: string,
): StorageMaintenanceAction {
  return migrateAtomicArtifact({
    id: "storage-maintenance-atomic-state",
    artifact: "atomic-state",
    path: statePath,
    state,
    apply,
    encryptionKey,
    missingMessage: "No atomic state file is present.",
    encryptedMessage: "Atomic state is already encrypted.",
    unreadableMessage: "Atomic state is unreadable; maintenance will not rewrite it.",
    plannedMessage: "Plaintext atomic state will be encrypted in place when --apply is used.",
    appliedMessage: "Atomic state was encrypted in place.",
  });
}

function migrateAtomicBackup(
  statePath: string,
  state: string,
  apply: boolean,
  encryptionKey: string,
): StorageMaintenanceAction {
  return migrateAtomicArtifact({
    id: "storage-maintenance-atomic-backup",
    artifact: "atomic-backup",
    path: `${statePath}.bak`,
    state,
    apply,
    encryptionKey,
    missingMessage: "No atomic backup file is present.",
    encryptedMessage: "Atomic backup is already encrypted.",
    unreadableMessage: "Atomic backup is unreadable; maintenance will not rewrite it.",
    plannedMessage: "Plaintext atomic backup will be encrypted in place when --apply is used.",
    appliedMessage: "Atomic backup was encrypted in place.",
  });
}

function migrateAtomicArtifact(input: {
  id: string;
  artifact: "atomic-state" | "atomic-backup";
  path: string;
  state: string;
  apply: boolean;
  encryptionKey: string;
  missingMessage: string;
  encryptedMessage: string;
  unreadableMessage: string;
  plannedMessage: string;
  appliedMessage: string;
}): StorageMaintenanceAction {
  if (input.state === "missing") {
    return {
      id: input.id,
      status: "skipped",
      artifact: input.artifact,
      message: input.missingMessage,
    };
  }
  if (input.state === "encrypted") {
    return {
      id: input.id,
      status: "skipped",
      artifact: input.artifact,
      message: input.encryptedMessage,
    };
  }
  if (input.state === "unreadable") {
    return {
      id: input.id,
      status: "blocked",
      artifact: input.artifact,
      message: input.unreadableMessage,
    };
  }

  if (!input.apply) {
    return {
      id: input.id,
      status: "planned",
      artifact: input.artifact,
      message: input.plannedMessage,
    };
  }

  const changed = encryptLocalStateFileInPlace(input.path, { encryptionKey: input.encryptionKey });
  return {
    id: input.id,
    status: changed ? "applied" : "skipped",
    artifact: input.artifact,
    message: changed
      ? input.appliedMessage
      : input.encryptedMessage,
  };
}

function migrateJsonlArtifact(
  path: string,
  artifact: "legacy-job-log" | "legacy-audit-log",
  format: string,
  state: string,
  apply: boolean,
  encryptionKey: string,
): StorageMaintenanceAction {
  if (state === "missing") {
    return {
      id: `storage-maintenance-${artifact}`,
      status: "skipped",
      artifact,
      message: "No legacy JSONL artifact is present.",
    };
  }
  if (state === "encrypted") {
    return {
      id: `storage-maintenance-${artifact}`,
      status: "skipped",
      artifact,
      message: "Legacy JSONL artifact is already encrypted.",
    };
  }
  if (state === "unreadable") {
    return {
      id: `storage-maintenance-${artifact}`,
      status: "blocked",
      artifact,
      message: "Legacy JSONL artifact is unreadable; maintenance will not rewrite it.",
    };
  }

  const lineCount = countNonEmptyLines(path);
  if (!apply) {
    return {
      id: `storage-maintenance-${artifact}`,
      status: "planned",
      artifact,
      count: lineCount,
      message: "Plaintext legacy JSONL lines will be encrypted in place when --apply is used.",
    };
  }

  const migratedCount = encryptJsonlFileInPlace(path, format, encryptionKey);
  return {
    id: `storage-maintenance-${artifact}`,
    status: "applied",
    artifact,
    count: migratedCount,
    message: "Plaintext legacy JSONL lines were encrypted in place.",
  };
}

function encryptJsonlFileInPlace(path: string, format: string, encryptionKey: string): number {
  const migratedLines: string[] = [];
  let encryptedCount = 0;
  for (const line of readLegacyStorageArtifact(path).split(/\r?\n/)) {
    if (!line.trim()) {
      continue;
    }
    const parsed = JSON.parse(line) as unknown;
    if (isEncryptedEnvelope(parsed, format)) {
      migratedLines.push(line);
      continue;
    }
    migratedLines.push(serializeMaybeEncryptedJson(parsed, {
      encryptionKey,
      format,
      missingKeyMessage: "storage maintenance missing encryption key",
      wrongKeyMessage: "storage maintenance wrong encryption key",
    }));
    encryptedCount += 1;
  }

  const tempPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
  const migrated = `${migratedLines.join("\n")}${migratedLines.length ? "\n" : ""}`;
  if (Buffer.byteLength(migrated, "utf8") > maxLegacyStorageArtifactBytes) {
    throw new SweepDustError("Encrypted legacy storage artifact exceeds the bounded file size", "INVARIANT_FAILED");
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(tempPath, migrated, "utf8");
  try {
    renameSync(tempPath, path);
  } catch (error) {
    try {
      unlinkSync(tempPath);
    } catch {
      // The original artifact is still intact; temp cleanup failure should not mask the root cause.
    }
    throw error;
  }
  return encryptedCount;
}

function countNonEmptyLines(path: string): number {
  if (!existsSync(path)) {
    return 0;
  }
  return readLegacyStorageArtifact(path).split(/\r?\n/).filter((line) => line.trim()).length;
}

function readLegacyStorageArtifact(path: string): string {
  return readBoundedUtf8File(path, {
    maxBytes: maxLegacyStorageArtifactBytes,
    description: "Sweep Dust legacy storage artifact",
  });
}

function isEncryptedEnvelope(value: unknown, format: string): boolean {
  return isEncryptedJsonEnvelope(value, format);
}

export function defaultStorageMaintenancePaths(env: NodeJS.ProcessEnv = process.env): StorageHardeningPaths {
  return {
    statePath: env["SWEEP_DUST_STATE_PATH"] ?? ".sweep-dust/state.json",
    jobLogPath: env["SWEEP_DUST_JOB_LOG_PATH"] ?? ".sweep-dust/jobs.jsonl",
    auditLogPath: env["SWEEP_DUST_AUDIT_LOG_PATH"] ?? ".sweep-dust/audit.jsonl",
    sqlitePath: env["SWEEP_DUST_SQLITE_PATH"] ?? ".sweep-dust/state.sqlite",
  };
}

export function assertValidStorageMaintenancePaths(paths: StorageHardeningPaths): void {
  for (const path of [paths.statePath, paths.jobLogPath, paths.auditLogPath, paths.sqlitePath]) {
    if (basename(path).trim().length === 0 || path.includes("\0")) {
      throw new SweepDustError("Invalid storage maintenance path", "INVARIANT_FAILED");
    }
  }
}
