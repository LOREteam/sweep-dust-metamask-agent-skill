import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, dirname } from "node:path";

import { readBoundedUtf8File } from "./boundedFile.js";
import { isEncryptedJsonEnvelope } from "./encryptedJson.js";

export const maxLegacyStorageArtifactBytes = 64 * 1024 * 1024;

export type StorageArtifactState = "missing" | "encrypted" | "plaintext" | "unreadable";

export interface StorageHardeningPaths {
  statePath: string;
  jobLogPath: string;
  auditLogPath: string;
  sqlitePath: string;
}

export interface StorageHardeningReport {
  encryptionConfigured: boolean;
  atomicState: StorageArtifactState;
  atomicBackup: StorageArtifactState;
  atomicLockPresent: boolean;
  atomicCorruptArtifactCount: number;
  sqliteWalPresent: boolean;
  sqliteShmPresent: boolean;
  sqliteJournalPresent: boolean;
  sqliteMasterJournalPresent: boolean;
  sqliteLockPresent: boolean;
  sqliteIndexArtifactCount: number;
  sqliteCorruptArtifactCount: number;
  legacyJobLog: StorageArtifactState;
  legacyAuditLog: StorageArtifactState;
  warnings: string[];
}

export function buildStorageHardeningReport(
  paths: StorageHardeningPaths,
  encryptionConfigured: boolean,
): StorageHardeningReport {
  const report: StorageHardeningReport = {
    encryptionConfigured,
    atomicState: classifyJsonArtifact(paths.statePath),
    atomicBackup: classifyJsonArtifact(`${paths.statePath}.bak`),
    atomicLockPresent: existsSync(`${paths.statePath}.lock`),
    atomicCorruptArtifactCount: countCorruptArtifacts(paths.statePath),
    sqliteWalPresent: existsSync(`${paths.sqlitePath}-wal`),
    sqliteShmPresent: existsSync(`${paths.sqlitePath}-shm`),
    sqliteJournalPresent: existsSync(`${paths.sqlitePath}-journal`),
    sqliteMasterJournalPresent: countSqliteMasterJournalArtifacts(paths.sqlitePath) > 0,
    sqliteLockPresent: existsSync(`${paths.sqlitePath}.lock`) || existsSync(`${paths.sqlitePath}-lock`),
    sqliteIndexArtifactCount: countSqliteIndexArtifacts(paths.sqlitePath),
    sqliteCorruptArtifactCount: countSqliteCorruptArtifacts(paths.sqlitePath),
    legacyJobLog: classifyJsonlArtifact(paths.jobLogPath),
    legacyAuditLog: classifyJsonlArtifact(paths.auditLogPath),
    warnings: [],
  };

  if (report.atomicLockPresent) {
    report.warnings.push("atomic lock file present");
  }
  if (report.atomicCorruptArtifactCount > 0) {
    report.warnings.push("corrupt atomic state artifacts present");
  }
  if (report.atomicState === "plaintext") {
    report.warnings.push(encryptionConfigured
      ? "plaintext atomic state can be encrypted with storage:migrate"
      : "plaintext atomic state remains on disk");
  }
  if (report.atomicBackup === "plaintext") {
    report.warnings.push(encryptionConfigured
      ? "plaintext atomic backup can be encrypted with storage:migrate or on next valid state write"
      : "plaintext atomic backup remains on disk");
  }
  if (report.legacyJobLog === "plaintext") {
    report.warnings.push("plaintext legacy job log remains on disk");
  }
  if (report.legacyAuditLog === "plaintext") {
    report.warnings.push("plaintext legacy audit log remains on disk");
  }
  if (
    report.sqliteWalPresent ||
    report.sqliteShmPresent ||
    report.sqliteJournalPresent ||
    report.sqliteMasterJournalPresent
  ) {
    report.warnings.push("SQLite WAL/SHM/journal metadata files present");
  }
  if (report.sqliteLockPresent || report.sqliteIndexArtifactCount > 0) {
    report.warnings.push("SQLite sidecar lock/index metadata files present");
  }
  if (report.sqliteCorruptArtifactCount > 0) {
    report.warnings.push("corrupt SQLite storage artifacts present");
  }

  return report;
}

function classifyJsonArtifact(path: string): StorageArtifactState {
  if (!existsSync(path)) {
    return "missing";
  }
  try {
    const text = readBoundedUtf8File(path, {
      maxBytes: maxLegacyStorageArtifactBytes,
      description: "Sweep Dust storage artifact",
    });
    const parsed = JSON.parse(text) as unknown;
    return isEncryptedEnvelope(parsed) ? "encrypted" : "plaintext";
  } catch {
    return "unreadable";
  }
}

function classifyJsonlArtifact(path: string): StorageArtifactState {
  if (!existsSync(path)) {
    return "missing";
  }
  try {
    const text = readBoundedUtf8File(path, {
      maxBytes: maxLegacyStorageArtifactBytes,
      description: "Sweep Dust legacy JSONL artifact",
    });
    const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
    if (lines.length === 0) {
      return "plaintext";
    }
    for (const line of lines) {
      const parsed = JSON.parse(line) as unknown;
      if (!isEncryptedEnvelope(parsed)) {
        return "plaintext";
      }
    }
    return "encrypted";
  } catch {
    return "unreadable";
  }
}

function countCorruptArtifacts(statePath: string): number {
  const directory = dirname(statePath);
  if (!existsSync(directory) || !statSafe(directory)?.isDirectory()) {
    return 0;
  }
  const prefix = `${basename(statePath)}.corrupt-`;
  return readdirNamesSafe(directory).filter((name) => name.startsWith(prefix)).length;
}

function countSqliteIndexArtifacts(sqlitePath: string): number {
  const directory = dirname(sqlitePath);
  if (!existsSync(directory) || !statSafe(directory)?.isDirectory()) {
    return 0;
  }
  const sqliteName = basename(sqlitePath);
  return readdirNamesSafe(directory).filter((name) =>
    name.startsWith(`${sqliteName}-index`) ||
    name.startsWith(`${sqliteName}.index`)
  ).length;
}

function countSqliteMasterJournalArtifacts(sqlitePath: string): number {
  const directory = dirname(sqlitePath);
  if (!existsSync(directory) || !statSafe(directory)?.isDirectory()) {
    return 0;
  }
  const sqliteName = basename(sqlitePath);
  return readdirNamesSafe(directory).filter((name) => name.startsWith(`${sqliteName}-mj`)).length;
}

function countSqliteCorruptArtifacts(sqlitePath: string): number {
  const directory = dirname(sqlitePath);
  if (!existsSync(directory) || !statSafe(directory)?.isDirectory()) {
    return 0;
  }
  const sqliteName = basename(sqlitePath);
  return readdirNamesSafe(directory).filter((name) =>
    name.startsWith(`${sqliteName}.corrupt-`) ||
    name.startsWith(`${sqliteName}-corrupt-`)
  ).length;
}

function readdirNamesSafe(path: string): string[] {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
}

function statSafe(path: string): ReturnType<typeof statSync> | undefined {
  try {
    return statSync(path);
  } catch {
    return undefined;
  }
}

function isEncryptedEnvelope(value: unknown): boolean {
  const supportedFormats = new Set([
    "sweep-dust-local-state",
    "sweep-dust-sqlite-payload",
    "sweep-dust-jsonl-job",
    "sweep-dust-jsonl-audit",
  ]);
  return [...supportedFormats].some((format) => isEncryptedJsonEnvelope(value, format));
}
