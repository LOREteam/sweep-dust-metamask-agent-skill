import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  createPersistentJobStore,
  createPersistentStatusStore,
  readPersistentAuditEvents,
} from "../src/storage/persistentStores.js";
import { localStateOptionsFromEnv } from "../src/storage/localState.js";
import {
  createVerifiedSqliteBackup,
  inspectVerifiedSqliteBackupReceipt,
  restoreVerifiedSqliteBackupDrill,
  sqliteBackupReceiptPath,
  verifySqliteBackup,
  verifiedSqliteBackupStaleAfterSeconds,
} from "../src/storage/sqliteStores.js";
import { safeTestEnv } from "./helpers/safeTestEnv.js";

const env = {
  SWEEP_DUST_STORAGE_KIND: "sqlite",
  SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-test-key-123",
};

describe("verified SQLite backup", () => {
  it.each([
    ["backup", "src/storageBackup.ts", "Usage: npm.cmd run storage:backup"],
    ["verification", "src/storageBackupVerify.ts", "Usage: npm.cmd run storage:verify-backup"],
    ["restore drill", "src/storageRestoreDrill.ts", "Usage: npm.cmd run storage:restore-drill"],
  ])("prints %s help without accessing storage", (_label, entrypoint, expectedUsage) => {
    const repositoryRoot = process.cwd();
    const dir = mkdtempSync(join(tmpdir(), "sweep-sqlite-backup-help-"));
    const sqlitePath = join(dir, "missing", "state.sqlite");
    const result = spawnSync(process.execPath, [
      resolve(repositoryRoot, "node_modules/tsx/dist/cli.mjs"),
      resolve(repositoryRoot, entrypoint),
      "--input",
      sqlitePath,
      "--output",
      join(dir, "should-not-exist.sqlite"),
      "--help",
    ], {
      cwd: dir,
      env: safeTestEnv({
        SWEEP_DUST_SQLITE_PATH: sqlitePath,
      }),
      encoding: "utf8",
      timeout: 5_000,
    });

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain(expectedUsage);
    expect(existsSync(join(dir, "missing"))).toBe(false);
    expect(existsSync(join(dir, "should-not-exist.sqlite"))).toBe(false);
  });

  it("backs up jobs and audit events and verifies the copied database", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-sqlite-backup-"));
    const paths = storagePaths(dir, join(dir, "state.sqlite"));
    const jobStore = createPersistentJobStore(paths, env);
    const statusStore = createPersistentStatusStore(paths, env);
    jobStore.reserveExecution({
      sweepId: "sweep-backup",
      mode: "execute",
      idempotencyKey: "backup-attempt-1",
      previewIntentHash: "a".repeat(64),
      tokenRegistryHash: "b".repeat(64),
      userAccount: "pending",
      sourceChainIds: [8453],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
    });
    statusStore.addEvent("sweep-backup", "executing", "Executing reviewed route");
    jobStore.close?.();
    statusStore.close?.();

    const backupPath = join(dir, "backups", "reviewed.sqlite");
    const report = await createVerifiedSqliteBackup(
      paths.sqlitePath!,
      backupPath,
      localStateOptionsFromEnv(env),
    );

    expect(report).toMatchObject({
      ok: true,
      jobCount: 1,
      auditEventCount: 1,
    });
    expect(report.pageCount).toBeGreaterThan(0);
    expect(report.byteCount).toBeGreaterThan(0);

    const bytesBeforeVerification = readFileSync(backupPath);
    expect(verifySqliteBackup(backupPath, localStateOptionsFromEnv(env))).toEqual(report);
    expect(readFileSync(backupPath)).toEqual(bytesBeforeVerification);

    const backupPaths = storagePaths(dir, backupPath);
    const backedUpJobs = createPersistentJobStore(backupPaths, env);
    expect(backedUpJobs.get("sweep-backup")).toMatchObject({
      idempotencyKey: "backup-attempt-1",
      previewIntentHash: "a".repeat(64),
    });
    backedUpJobs.close?.();
    expect(readPersistentAuditEvents(backupPaths, "sweep-backup", env)).toHaveLength(1);

    const receiptPath = sqliteBackupReceiptPath(paths.sqlitePath!);
    const nowUnixSeconds = Math.floor(Date.now() / 1_000);
    expect(readFileSync(receiptPath, "utf8")).not.toContain(backupPath);
    expect(inspectVerifiedSqliteBackupReceipt(
      paths.sqlitePath!,
      nowUnixSeconds,
      localStateOptionsFromEnv(env),
    )).toMatchObject({ status: "pass", ageSeconds: expect.any(Number) });
    expect(inspectVerifiedSqliteBackupReceipt(
      paths.sqlitePath!,
      nowUnixSeconds + verifiedSqliteBackupStaleAfterSeconds + 1,
      localStateOptionsFromEnv(env),
    )).toEqual({ status: "stale", ageSeconds: expect.any(Number) });

    writeFileSync(backupPath, "tampered-after-verification", "utf8");
    expect(inspectVerifiedSqliteBackupReceipt(
      paths.sqlitePath!,
      nowUnixSeconds,
      localStateOptionsFromEnv(env),
    )).toEqual({ status: "unavailable", ageSeconds: null });

    unlinkSync(backupPath);
    expect(inspectVerifiedSqliteBackupReceipt(
      paths.sqlitePath!,
      nowUnixSeconds,
      localStateOptionsFromEnv(env),
    )).toEqual({ status: "missing", ageSeconds: null });
  });

  it("never overwrites an existing destination", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-sqlite-backup-existing-"));
    const paths = storagePaths(dir, join(dir, "state.sqlite"));
    const jobStore = createPersistentJobStore(paths, env);
    jobStore.close?.();
    const backupPath = join(dir, "existing.sqlite");
    writeFileSync(backupPath, "existing-backup", "utf8");

    await expect(createVerifiedSqliteBackup(
      paths.sqlitePath!,
      backupPath,
      localStateOptionsFromEnv(env),
    )).rejects.toThrow("destination already exists");
    expect(readFileSync(backupPath, "utf8")).toBe("existing-backup");
  });

  it("does not publish a backup when the source fails integrity checks", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-sqlite-backup-corrupt-"));
    const sourcePath = join(dir, "corrupt.sqlite");
    const backupPath = join(dir, "backup.sqlite");
    writeFileSync(sourcePath, "not-a-sqlite-database", "utf8");

    await expect(createVerifiedSqliteBackup(
      sourcePath,
      backupPath,
      localStateOptionsFromEnv(env),
    )).rejects.toMatchObject({
      message: "SQLite storage integrity check failed",
      code: "INVARIANT_FAILED",
    });
    expect(existsSync(backupPath)).toBe(false);
  });

  it("fails closed when an existing encrypted backup is verified with the wrong key", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-sqlite-backup-key-"));
    const paths = storagePaths(dir, join(dir, "state.sqlite"));
    const jobStore = createPersistentJobStore(paths, env);
    jobStore.reserveExecution({
      sweepId: "sweep-backup-key",
      mode: "execute",
      idempotencyKey: "backup-key-attempt-1",
      previewIntentHash: "a".repeat(64),
      tokenRegistryHash: "b".repeat(64),
      userAccount: "pending",
      sourceChainIds: [8453],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
    });
    jobStore.close?.();
    const backupPath = join(dir, "reviewed.sqlite");
    await createVerifiedSqliteBackup(paths.sqlitePath!, backupPath, localStateOptionsFromEnv(env));

    expect(() => verifySqliteBackup(backupPath, localStateOptionsFromEnv({
      ...env,
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "different-local-state-key-456",
    }))).toThrow("authenticated payload");
  });

  it("rejects a corrupt existing backup without modifying it", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-sqlite-verify-corrupt-"));
    const backupPath = join(dir, "corrupt.sqlite");
    writeFileSync(backupPath, "not-a-sqlite-database", "utf8");
    const bytesBeforeVerification = readFileSync(backupPath);

    expect(() => verifySqliteBackup(backupPath, localStateOptionsFromEnv(env))).toThrow(
      "SQLite storage integrity check failed",
    );
    expect(readFileSync(backupPath)).toEqual(bytesBeforeVerification);
  });

  it("restores and re-verifies a reviewed backup at a new inactive target", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-sqlite-restore-drill-"));
    const paths = storagePaths(join(dir, "live"), join(dir, "live", "state.sqlite"));
    const jobStore = createPersistentJobStore(paths, env);
    jobStore.reserveExecution({
      sweepId: "sweep-restore-drill",
      mode: "execute",
      idempotencyKey: "restore-attempt-1",
      previewIntentHash: "a".repeat(64),
      tokenRegistryHash: "b".repeat(64),
      userAccount: "pending",
      sourceChainIds: [8453],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
    });
    jobStore.close?.();
    const backupPath = join(dir, "backup", "reviewed.sqlite");
    await createVerifiedSqliteBackup(paths.sqlitePath!, backupPath, localStateOptionsFromEnv(env));
    const liveBytes = readFileSync(paths.sqlitePath!);
    const targetPath = join(dir, "restore-drill", "restored.sqlite");

    const report = restoreVerifiedSqliteBackupDrill(
      backupPath,
      targetPath,
      localStateOptionsFromEnv(env),
    );

    expect(report).toEqual(verifySqliteBackup(targetPath, localStateOptionsFromEnv(env)));
    expect(readFileSync(paths.sqlitePath!)).toEqual(liveBytes);
    const restoredStore = createPersistentJobStore(storagePaths(join(dir, "restore-drill"), targetPath), env);
    expect(restoredStore.get("sweep-restore-drill")).toMatchObject({
      idempotencyKey: "restore-attempt-1",
    });
    restoredStore.close?.();
  }, 15_000);

  it("never overwrites an existing restore target", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-sqlite-restore-existing-"));
    const paths = storagePaths(join(dir, "source"), join(dir, "source", "state.sqlite"));
    createPersistentJobStore(paths, env).close?.();
    const backupPath = join(dir, "backup", "reviewed.sqlite");
    await createVerifiedSqliteBackup(paths.sqlitePath!, backupPath, localStateOptionsFromEnv(env));
    const targetPath = join(dir, "target", "existing.sqlite");
    mkdirSync(join(dir, "target"));
    writeFileSync(targetPath, "do-not-overwrite", "utf8");

    expect(() => restoreVerifiedSqliteBackupDrill(
      backupPath,
      targetPath,
      localStateOptionsFromEnv(env),
    )).toThrow("destination already exists");
    expect(readFileSync(targetPath, "utf8")).toBe("do-not-overwrite");
  });

  it("does not create a restore target for a wrong key or corrupt source", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-sqlite-restore-invalid-"));
    const paths = storagePaths(join(dir, "source"), join(dir, "source", "state.sqlite"));
    const jobStore = createPersistentJobStore(paths, env);
    jobStore.reserveExecution({
      sweepId: "sweep-restore-key",
      mode: "execute",
      idempotencyKey: "restore-key-1",
      previewIntentHash: "a".repeat(64),
      tokenRegistryHash: "b".repeat(64),
      userAccount: "pending",
      sourceChainIds: [8453],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
    });
    jobStore.close?.();
    const backupPath = join(dir, "backup", "reviewed.sqlite");
    await createVerifiedSqliteBackup(paths.sqlitePath!, backupPath, localStateOptionsFromEnv(env));
    const wrongKeyTarget = join(dir, "wrong-key-target", "restored.sqlite");

    expect(() => restoreVerifiedSqliteBackupDrill(
      backupPath,
      wrongKeyTarget,
      localStateOptionsFromEnv({
        ...env,
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "different-local-state-key-456",
      }),
    )).toThrow("authenticated payload");
    expect(existsSync(wrongKeyTarget)).toBe(false);

    const corruptPath = join(dir, "corrupt.sqlite");
    const corruptTarget = join(dir, "corrupt-target", "restored.sqlite");
    writeFileSync(corruptPath, "not-a-sqlite-database", "utf8");
    expect(() => restoreVerifiedSqliteBackupDrill(
      corruptPath,
      corruptTarget,
      localStateOptionsFromEnv(env),
    )).toThrow("SQLite storage integrity check failed");
    expect(existsSync(corruptTarget)).toBe(false);
  });

  it("rejects a restore source reached through a symlink or junction", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-sqlite-restore-alias-"));
    const paths = storagePaths(join(dir, "source"), join(dir, "source", "state.sqlite"));
    createPersistentJobStore(paths, env).close?.();
    const backupDirectory = join(dir, "backup");
    const backupPath = join(backupDirectory, "reviewed.sqlite");
    await createVerifiedSqliteBackup(paths.sqlitePath!, backupPath, localStateOptionsFromEnv(env));
    const aliasDirectory = join(dir, "backup-alias");
    symlinkSync(backupDirectory, aliasDirectory, process.platform === "win32" ? "junction" : "dir");
    const aliasedBackupPath = join(aliasDirectory, "reviewed.sqlite");
    const targetPath = join(dir, "target", "restored.sqlite");

    expect(() => restoreVerifiedSqliteBackupDrill(
      aliasedBackupPath,
      targetPath,
      localStateOptionsFromEnv(env),
    )).toThrow("must not contain links or aliases");
    expect(existsSync(targetPath)).toBe(false);
  });
});

function storagePaths(dir: string, sqlitePath: string) {
  return {
    statePath: join(dir, "state.json"),
    jobLogPath: join(dir, "jobs.jsonl"),
    auditLogPath: join(dir, "audit.jsonl"),
    sqlitePath,
  };
}
