import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { readLocalState, writeLocalStateAtomic } from "../src/storage/localState.js";
import { serializeMaybeEncryptedJson } from "../src/storage/encryptedJson.js";
import {
  createPersistentJobStore,
  createPersistentStatusStore,
  readPersistentAuditEvents,
} from "../src/storage/persistentStores.js";
import { buildStorageHardeningReport } from "../src/storage/storageHardening.js";
import { runStorageMaintenance, type StorageMaintenanceReport } from "../src/storage/storageMaintenance.js";
import { assertOwnedDedicatedStateRoot } from "../src/storage/privateLocalPath.js";
import { safeTestEnv } from "./helpers/safeTestEnv.js";

const encryptionKey = "local-state-test-key-123";

describe("storage maintenance", () => {
  it("prints help before applying any storage migration", () => {
    const repositoryRoot = process.cwd();
    const dir = mkdtempSync(join(tmpdir(), "sweep-storage-maintenance-help-"));
    const paths = storagePaths(dir);
    seedPlaintextStorageArtifacts(paths);
    const stateBefore = readFileSync(paths.statePath, "utf8");
    const jobsBefore = readFileSync(paths.jobLogPath, "utf8");
    const auditBefore = readFileSync(paths.auditLogPath, "utf8");

    const result = spawnSync(process.execPath, [
      resolve(repositoryRoot, "node_modules/tsx/dist/cli.mjs"),
      resolve(repositoryRoot, "src/storageMaintenance.ts"),
      "--apply",
      "--help",
    ], {
      cwd: dir,
      env: safeTestEnv({
        SWEEP_DUST_STATE_PATH: paths.statePath,
        SWEEP_DUST_JOB_LOG_PATH: paths.jobLogPath,
        SWEEP_DUST_AUDIT_LOG_PATH: paths.auditLogPath,
        SWEEP_DUST_SQLITE_PATH: paths.sqlitePath,
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: encryptionKey,
      }),
      encoding: "utf8",
      timeout: 5_000,
    });

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Usage: npm.cmd run storage:migrate");
    expect(readFileSync(paths.statePath, "utf8")).toBe(stateBefore);
    expect(readFileSync(paths.jobLogPath, "utf8")).toBe(jobsBefore);
    expect(readFileSync(paths.auditLogPath, "utf8")).toBe(auditBefore);
  });

  it("blocks migration without printing plaintext artifact contents when encryption is not configured", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-storage-maintenance-no-key-"));
    const paths = storagePaths(dir);
    seedPlaintextStorageArtifacts(paths);

    const report = runStorageMaintenance(paths, {}, { apply: false });

    expect(report.ok).toBe(false);
    expect(report.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "storage-maintenance-encryption-key-required",
        status: "blocked",
        artifact: "atomic-state",
      }),
      expect.objectContaining({
        id: "storage-maintenance-encryption-key-required",
        status: "blocked",
        artifact: "atomic-backup",
      }),
      expect.objectContaining({
        id: "storage-maintenance-encryption-key-required",
        status: "blocked",
        artifact: "legacy-job-log",
        count: 2,
      }),
      expect.objectContaining({
        id: "storage-maintenance-encryption-key-required",
        status: "blocked",
        artifact: "legacy-audit-log",
        count: 1,
      }),
    ]));
    expect(report.actions.filter((action) => action.id === "storage-maintenance-encryption-key-required"))
      .toHaveLength(4);
    expect(reportText(report)).not.toContain("plaintext-before-encryption");
    expect(reportText(report)).not.toContain("active-after-backup");
    expect(reportText(report)).not.toContain("quote-secret-not-for-output");
    expect(reportText(report)).not.toContain("quote-secret-1");
    expect(reportText(report)).not.toContain("poll-secret-1");
    expect(reportText(report)).not.toContain("raw-secret-output");
  });

  it("passes without an encryption key when no readable plaintext artifacts need migration", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-storage-maintenance-empty-no-key-"));
    const paths = storagePaths(dir);

    const report = runStorageMaintenance(paths, {}, { apply: false });

    expect(report.ok).toBe(true);
    expect(report.actions).toEqual([
      expect.objectContaining({
        id: "storage-maintenance-encryption-key-required",
        status: "skipped",
        count: 0,
      }),
    ]);
  });

  it("blocks malformed encrypted-looking artifacts instead of treating them as hardened", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-storage-maintenance-malformed-envelope-"));
    const paths = storagePaths(dir);
    writeFileSync(paths.statePath, JSON.stringify(malformedEncryptedEnvelope("sweep-dust-local-state")), "utf8");
    writeFileSync(
      paths.jobLogPath,
      `${JSON.stringify(malformedEncryptedEnvelope("sweep-dust-jsonl-job"))}\n`,
      "utf8",
    );

    const report = runStorageMaintenance(paths, {}, { apply: false });

    expect(report.ok).toBe(false);
    expect(report.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "storage-maintenance-encryption-key-required",
        status: "blocked",
        artifact: "atomic-state",
      }),
      expect.objectContaining({
        id: "storage-maintenance-encryption-key-required",
        status: "blocked",
        artifact: "legacy-job-log",
      }),
    ]));
  });

  it("does not classify mixed encrypted and plaintext JSONL as hardened", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-storage-maintenance-mixed-jsonl-"));
    const paths = storagePaths(dir);
    const encryptedLine = serializeMaybeEncryptedJson({ sweepId: "encrypted-job" }, {
      encryptionKey,
      format: "sweep-dust-jsonl-job",
      missingKeyMessage: "missing key",
      wrongKeyMessage: "wrong key or malformed envelope",
    });
    writeFileSync(
      paths.jobLogPath,
      `${encryptedLine}\n${JSON.stringify({ sweepId: "plaintext-job" })}\n`,
      "utf8",
    );

    expect(buildStorageHardeningReport(paths, true)).toMatchObject({
      legacyJobLog: "plaintext",
    });
  });

  it("classifies oversized legacy artifacts as unreadable without loading them", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-storage-maintenance-oversized-"));
    const paths = storagePaths(dir);
    writeFileSync(paths.jobLogPath, "", "utf8");
    truncateSync(paths.jobLogPath, 64 * 1024 * 1024 + 1);

    expect(buildStorageHardeningReport(paths, true)).toMatchObject({
      legacyJobLog: "unreadable",
    });
    expect(runStorageMaintenance(paths, env(), { apply: false })).toMatchObject({
      ok: false,
      actions: expect.arrayContaining([
        expect.objectContaining({
          id: "storage-maintenance-legacy-job-log",
          status: "blocked",
        }),
      ]),
    });
  });

  it("dry-runs readable plaintext backup and legacy JSONL migration without rewriting files", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-storage-maintenance-dry-run-"));
    const paths = storagePaths(dir);
    seedPlaintextStorageArtifacts(paths);
    const beforeState = readFileSync(paths.statePath, "utf8");
    const beforeJobLog = readFileSync(paths.jobLogPath, "utf8");
    const beforeAuditLog = readFileSync(paths.auditLogPath, "utf8");

    const report = runStorageMaintenance(paths, env(), { apply: false });

    expect(report.ok).toBe(true);
    expect(report.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "storage-maintenance-atomic-state",
        status: "planned",
      }),
      expect.objectContaining({
        id: "storage-maintenance-atomic-backup",
        status: "planned",
      }),
      expect.objectContaining({
        id: "storage-maintenance-legacy-job-log",
        status: "planned",
        count: 2,
      }),
      expect.objectContaining({
        id: "storage-maintenance-legacy-audit-log",
        status: "planned",
        count: 1,
      }),
    ]));
    expect(readFileSync(paths.statePath, "utf8")).toBe(beforeState);
    expect(readFileSync(paths.jobLogPath, "utf8")).toBe(beforeJobLog);
    expect(readFileSync(paths.auditLogPath, "utf8")).toBe(beforeAuditLog);
  });

  it("encrypts readable plaintext backup and legacy JSONL artifacts in place", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-storage-maintenance-apply-"));
    const paths = storagePaths(dir);
    seedPlaintextStorageArtifacts(paths);

    const report = runStorageMaintenance(paths, env(), { apply: true });

    expect(report.ok).toBe(true);
    expect(report.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "storage-maintenance-atomic-state",
        status: "applied",
      }),
      expect.objectContaining({
        id: "storage-maintenance-atomic-backup",
        status: "applied",
      }),
      expect.objectContaining({
        id: "storage-maintenance-legacy-job-log",
        status: "applied",
        count: 2,
      }),
      expect.objectContaining({
        id: "storage-maintenance-legacy-audit-log",
        status: "applied",
        count: 1,
      }),
    ]));

    const rawAfter = [
      readFileSync(paths.statePath, "utf8"),
      readFileSync(`${paths.statePath}.bak`, "utf8"),
      readFileSync(paths.jobLogPath, "utf8"),
      readFileSync(paths.auditLogPath, "utf8"),
      ...readdirSync(dir).map((name) => readFileSync(join(dir, name), "utf8")),
    ].join("\n");
    expect(rawAfter).not.toContain("plaintext-before-encryption");
    expect(rawAfter).not.toContain("quote-secret-1");
    expect(rawAfter).not.toContain("poll-secret-1");
    expect(rawAfter).not.toContain("raw-secret-output");
    expect(rawAfter).not.toContain("active-after-backup");
    expect(readdirSync(dir).filter((name) => name.includes("plaintext"))).toHaveLength(0);

    expect(readLocalState(paths.statePath, { encryptionKey }).jobs).toEqual([
      { sweepId: "active-after-backup" },
    ]);
    expect(readLocalState(`${paths.statePath}.bak`, { encryptionKey }).jobs).toEqual([
      { sweepId: "plaintext-before-encryption" },
    ]);
    expect(createPersistentJobStore(paths, env()).get("sweep-jsonl")).toMatchObject({
      quoteIds: ["quote-secret-1"],
      pollingIds: ["poll-secret-1"],
    });
    expect(readPersistentAuditEvents(paths, "sweep-jsonl", env())).toEqual([
      expect.objectContaining({
        metadata: {
          raw: "raw-secret-output",
          quoteId: "quote-secret-1",
        },
      }),
    ]);

    expect(buildStorageHardeningReport(paths, true)).toMatchObject({
      atomicState: "encrypted",
      atomicBackup: "encrypted",
      legacyJobLog: "encrypted",
      legacyAuditLog: "encrypted",
    });
  });

  it("reports corrupt and SQLite metadata artifacts without reading, moving, or deleting them", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-storage-maintenance-inventory-"));
    const paths = storagePaths(dir);
    writeFileSync(`${paths.statePath}.corrupt-secret`, "corrupt-secret-not-for-output", "utf8");
    writeFileSync(`${paths.sqlitePath}-wal`, "wal-secret-not-for-output", "utf8");
    writeFileSync(`${paths.sqlitePath}-shm`, "shm-secret-not-for-output", "utf8");
    writeFileSync(`${paths.sqlitePath}-journal`, "journal-secret-not-for-output", "utf8");

    const report = runStorageMaintenance(paths, env(), { apply: true });

    expect(report.ok).toBe(false);
    expect(report.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "storage-maintenance-corrupt-artifacts-inventory",
        status: "blocked",
        count: 1,
      }),
      expect.objectContaining({
        id: "storage-maintenance-sqlite-metadata-inventory",
        status: "blocked",
        count: 3,
      }),
    ]));
    expect(existsSync(`${paths.statePath}.corrupt-secret`)).toBe(true);
    expect(existsSync(`${paths.sqlitePath}-wal`)).toBe(true);
    expect(existsSync(`${paths.sqlitePath}-shm`)).toBe(true);
    expect(existsSync(`${paths.sqlitePath}-journal`)).toBe(true);
    expect(reportText(report)).not.toContain("corrupt-secret-not-for-output");
    expect(reportText(report)).not.toContain("wal-secret-not-for-output");
    expect(reportText(report)).not.toContain("shm-secret-not-for-output");
    expect(reportText(report)).not.toContain("journal-secret-not-for-output");
  });

  it("reports SQLite sidecar lock and index artifacts without reading, moving, or deleting them", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-storage-maintenance-sqlite-sidecar-"));
    const paths = storagePaths(dir);
    writeFileSync(`${paths.sqlitePath}.lock`, "sqlite-lock-secret-not-for-output", "utf8");
    writeFileSync(`${paths.sqlitePath}-index-secret`, "sqlite-index-secret-not-for-output", "utf8");

    const report = runStorageMaintenance(paths, env(), { apply: true });

    expect(report.ok).toBe(false);
    expect(report.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "storage-maintenance-sqlite-metadata-inventory",
        status: "blocked",
        artifact: "sqlite-metadata",
        count: 2,
      }),
    ]));
    expect(existsSync(`${paths.sqlitePath}.lock`)).toBe(true);
    expect(existsSync(`${paths.sqlitePath}-index-secret`)).toBe(true);
    expect(reportText(report)).not.toContain("sqlite-lock-secret-not-for-output");
    expect(reportText(report)).not.toContain("sqlite-index-secret-not-for-output");
  });

  it("reports SQLite corrupt artifacts without reading, moving, or deleting them", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-storage-maintenance-sqlite-corrupt-"));
    const paths = storagePaths(dir);
    writeFileSync(`${paths.sqlitePath}.corrupt-secret`, "sqlite-corrupt-secret-not-for-output", "utf8");
    writeFileSync(`${paths.sqlitePath}-corrupt-secret`, "sqlite-corrupt-secret-not-for-output", "utf8");

    const report = runStorageMaintenance(paths, env(), { apply: true });

    expect(report.ok).toBe(false);
    expect(report.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "storage-maintenance-sqlite-corrupt-artifacts-inventory",
        status: "blocked",
        artifact: "sqlite-corrupt-artifacts",
        count: 2,
      }),
    ]));
    expect(existsSync(`${paths.sqlitePath}.corrupt-secret`)).toBe(true);
    expect(existsSync(`${paths.sqlitePath}-corrupt-secret`)).toBe(true);
    expect(reportText(report)).not.toContain("sqlite-corrupt-secret-not-for-output");
  });

  it("reports atomic lock artifacts without reading, moving, or deleting them", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-storage-maintenance-lock-"));
    const paths = storagePaths(dir);
    writeFileSync(`${paths.statePath}.lock`, "lock-secret-not-for-output", "utf8");

    const report = runStorageMaintenance(paths, env(), { apply: true });

    expect(report.ok).toBe(false);
    expect(report.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "storage-maintenance-atomic-lock-inventory",
        status: "blocked",
        artifact: "atomic-lock",
        count: 1,
      }),
    ]));
    expect(existsSync(`${paths.statePath}.lock`)).toBe(true);
    expect(reportText(report)).not.toContain("lock-secret-not-for-output");
  });

  it("plans SQLite WAL checkpoint only when explicitly requested", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-storage-maintenance-sqlite-checkpoint-"));
    const paths = storagePaths(dir);
    writeFileSync(paths.sqlitePath, "placeholder database bytes", "utf8");
    writeFileSync(`${paths.sqlitePath}-wal`, "wal-secret-not-for-output", "utf8");
    writeFileSync(`${paths.sqlitePath}-shm`, "shm-secret-not-for-output", "utf8");

    const defaultReport = runStorageMaintenance(paths, env(), { apply: false });
    const checkpointReport = runStorageMaintenance(paths, env(), {
      apply: false,
      checkpointSqlite: true,
    });

    expect(defaultReport.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "storage-maintenance-sqlite-metadata-inventory",
        status: "skipped",
      }),
    ]));
    expect(defaultReport.ok).toBe(true);
    expect(checkpointReport.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "storage-maintenance-sqlite-metadata-checkpoint",
        status: "planned",
        count: 2,
      }),
    ]));
    expect(reportText(checkpointReport)).not.toContain("wal-secret-not-for-output");
    expect(reportText(checkpointReport)).not.toContain("shm-secret-not-for-output");
  });

  it("does not checkpoint SQLite rollback journal metadata automatically", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-storage-maintenance-sqlite-journal-"));
    const paths = storagePaths(dir);
    writeFileSync(paths.sqlitePath, "placeholder database bytes", "utf8");
    writeFileSync(`${paths.sqlitePath}-journal`, "journal-secret-not-for-output", "utf8");

    const report = runStorageMaintenance(paths, env(), {
      apply: false,
      checkpointSqlite: true,
    });

    expect(report.ok).toBe(false);
    expect(report.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "storage-maintenance-sqlite-metadata-inventory",
        status: "blocked",
        count: 1,
      }),
    ]));
    expect(reportText(report)).not.toContain("journal-secret-not-for-output");
  });

  it("skips SQLite checkpoint when no WAL or SHM metadata is present", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-storage-maintenance-no-sqlite-metadata-"));
    const paths = storagePaths(dir);

    const report = runStorageMaintenance(paths, env(), {
      apply: true,
      checkpointSqlite: true,
    });

    expect(report.ok).toBe(true);
    expect(report.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "storage-maintenance-sqlite-metadata-checkpoint",
        status: "skipped",
        count: 0,
      }),
    ]));
  });

  it("loads SQLite only when applying an explicit WAL checkpoint", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-storage-maintenance-lazy-sqlite-"));
    const paths = storagePaths(dir);
    const executedSql: string[] = [];
    const closed: boolean[] = [];
    writeFileSync(paths.sqlitePath, "placeholder database bytes", "utf8");
    writeFileSync(`${paths.sqlitePath}-wal`, "wal-secret-not-for-output", "utf8");

    const report = runStorageMaintenance(paths, env(), {
      apply: true,
      checkpointSqlite: true,
      sqliteDatabaseFactory: (sqlitePath) => {
        expect(sqlitePath).toBe(paths.sqlitePath);
        return {
          exec: (sql) => executedSql.push(sql),
          close: () => closed.push(true),
        };
      },
    });

    expect(report.ok).toBe(true);
    expect(report.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "storage-maintenance-sqlite-metadata-checkpoint",
        status: "applied",
        count: 1,
      }),
    ]));
    expect(executedSql).toEqual(["pragma wal_checkpoint(truncate)"]);
    expect(closed).toEqual([true]);
    expect(reportText(report)).not.toContain("wal-secret-not-for-output");
  });

  it("plans private ACL recovery without changing permissions in dry-run mode", () => {
    const dir = ownedStorageDirectory("sweep-storage-maintenance-acl-plan-");
    const paths = storagePaths(dir);
    const hardenCalls: string[] = [];

    const report = runStorageMaintenance(paths, env(), {
      apply: false,
      hardenPrivateAcl: true,
      privatePathInspector: () => "fail",
      privatePathHardener: (path) => hardenCalls.push(path),
    });

    expect(report.actions).toEqual(expect.arrayContaining([expect.objectContaining({
      id: "storage-maintenance-private-acl",
      status: "planned",
      artifact: "private-acl",
    })]));
    expect(hardenCalls).toEqual([]);
  });

  it("applies and verifies private ACL recovery only with explicit apply", () => {
    const dir = ownedStorageDirectory("sweep-storage-maintenance-acl-apply-");
    const paths = storagePaths(dir);
    writeFileSync(join(dir, "unrelated-sibling.txt"), "untouched", "utf8");
    let hardened = false;
    const hardenedPaths: string[] = [];

    const report = runStorageMaintenance(paths, env(), {
      apply: true,
      hardenPrivateAcl: true,
      privatePathInspector: () => hardened ? "pass" : "fail",
      privatePathHardener: (path, kind) => {
        expect(kind).toBe("directory");
        hardenedPaths.push(path);
        hardened = true;
      },
    });

    expect(report.ok).toBe(true);
    expect(report.actions).toEqual(expect.arrayContaining([expect.objectContaining({
      id: "storage-maintenance-private-acl",
      status: "applied",
      artifact: "private-acl",
    })]));
    expect(hardenedPaths).toEqual([dir]);
    expect(readFileSync(join(dir, "unrelated-sibling.txt"), "utf8")).toBe("untouched");
  });

  it("returns a bounded blocker when private ACL recovery cannot be verified", () => {
    const dir = ownedStorageDirectory("sweep-storage-maintenance-acl-fail-");
    const paths = storagePaths(dir);

    const report = runStorageMaintenance(paths, env(), {
      apply: true,
      hardenPrivateAcl: true,
      privatePathInspector: () => "fail",
      privatePathHardener: () => {
        throw new Error("private SID and storage path must not escape");
      },
    });

    expect(report.ok).toBe(false);
    expect(report.actions).toEqual(expect.arrayContaining([expect.objectContaining({
      id: "storage-maintenance-private-acl",
      status: "blocked",
      artifact: "private-acl",
    })]));
    expect(reportText(report)).not.toContain("private SID");
    expect(reportText(report)).not.toContain(dir);
  });

  it("blocks unsafe or unowned ACL roots before invoking the hardener", () => {
    const broadRoot = mkdtempSync(join(tmpdir(), "sweep-storage-maintenance-broad-"));
    const unownedRoot = join(broadRoot, "existing-unowned");
    mkdirSync(unownedRoot);
    writeFileSync(join(unownedRoot, "sibling.txt"), "untouched", "utf8");

    for (const directory of [broadRoot, unownedRoot]) {
      const hardenCalls: string[] = [];
      const inspectCalls: string[] = [];
      const report = runStorageMaintenance(storagePaths(directory), env(), {
        apply: true,
        hardenPrivateAcl: true,
        privatePathInspector: (path) => {
          inspectCalls.push(path);
          return "fail";
        },
        privatePathHardener: (path) => hardenCalls.push(path),
      });
      expect(report.actions).toEqual(expect.arrayContaining([expect.objectContaining({
        id: "storage-maintenance-private-acl",
        status: "blocked",
      })]));
      expect(inspectCalls).toEqual([]);
      expect(hardenCalls).toEqual([]);
    }
    expect(readFileSync(join(unownedRoot, "sibling.txt"), "utf8")).toBe("untouched");
    expect(readFileSync(join(process.cwd(), "src", "storage", "privateLocalPath.ts"), "utf8"))
      .not.toContain("EnumerateFileSystemEntries");
  });
});

function seedPlaintextStorageArtifacts(paths: ReturnType<typeof storagePaths>): void {
  writeLocalStateAtomic(paths.statePath, {
    version: 1,
    jobs: [{ sweepId: "plaintext-before-encryption" }],
    audit: [],
  });
  writeLocalStateAtomic(paths.statePath, {
    version: 1,
    jobs: [{ sweepId: "active-after-backup" }],
    audit: [],
  });

  const plaintextEnv = { SWEEP_DUST_STORAGE_KIND: "jsonl" };
  const jobStore = createPersistentJobStore(paths, plaintextEnv);
  createPersistentStatusStore(paths, plaintextEnv).addEvent("sweep-jsonl", "executing", "Executing", {
    raw: "raw-secret-output",
    quoteId: "quote-secret-1",
  });
  jobStore.create({
    sweepId: "sweep-jsonl",
    mode: "execute",
    userAccount: "pending",
    sourceChainIds: [59144],
    destinationChainId: 59144,
    destinationSymbol: "ETH",
  });
  jobStore.update("sweep-jsonl", {
    quoteIds: ["quote-secret-1"],
    pollingIds: ["poll-secret-1"],
  });
}

function storagePaths(dir: string) {
  return {
    statePath: join(dir, "state.json"),
    jobLogPath: join(dir, "jobs.jsonl"),
    auditLogPath: join(dir, "audit.jsonl"),
    sqlitePath: join(dir, "state.sqlite"),
  };
}

function ownedStorageDirectory(prefix: string): string {
  const parent = mkdtempSync(join(tmpdir(), prefix));
  const directory = join(parent, "state");
  return assertOwnedDedicatedStateRoot(directory, {
    homeDirectory: join(parent, "home"),
    workspaceDirectory: join(parent, "workspace"),
  });
}

function env() {
  return {
    SWEEP_DUST_STORAGE_KIND: "jsonl",
    SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: encryptionKey,
  };
}

function reportText(report: StorageMaintenanceReport): string {
  return JSON.stringify(report);
}

function malformedEncryptedEnvelope(format: string): object {
  return {
    version: 1,
    format,
    encryption: {},
    ciphertext: "malformed",
  };
}
