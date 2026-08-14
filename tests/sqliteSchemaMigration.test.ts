import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";

import { describe, expect, it } from "vitest";

import { createPersistentJobStore } from "../src/storage/persistentStores.js";
import {
  currentSqliteSchemaVersion,
  migrateSqliteSchemaWithVerifiedBackup,
  verifySqliteMigrationBackup,
} from "../src/storage/sqliteStores.js";
import { safeTestEnv } from "./helpers/safeTestEnv.js";

const sqlite = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (path: string) => {
    exec(sql: string): void;
    prepare(sql: string): { get(): Record<string, unknown>; all(): Record<string, unknown>[] };
    close(): void;
  };
};

describe("versioned SQLite schema migration", () => {
  it("prints help without reading storage", () => {
    const missing = join(mkdtempSync(join(tmpdir(), "sweep-schema-help-")), "missing.sqlite");
    const result = spawnSync(process.execPath, [
      resolve(process.cwd(), "node_modules/tsx/dist/cli.mjs"),
      resolve(process.cwd(), "src/storageSchemaMigrate.ts"),
      "--input",
      missing,
      "--backup",
      `${missing}.backup`,
      "--help",
    ], { encoding: "utf8", env: safeTestEnv() });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("storage:schema-migrate");
    expect(existsSync(missing)).toBe(false);
  });

  it("fails startup closed, then backs up and atomically migrates a legacy database", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-schema-migrate-"));
    const sqlitePath = join(dir, "state.sqlite");
    const backupPath = join(dir, "backup", "pre-migration.sqlite");
    createLegacyDatabase(sqlitePath);
    const paths = storagePaths(dir, sqlitePath);

    expect(() => createPersistentJobStore(paths, { SWEEP_DUST_STORAGE_KIND: "sqlite" }))
      .toThrow("SQLite schema migration is required before startup");

    const report = await migrateSqliteSchemaWithVerifiedBackup(sqlitePath, backupPath);

    expect(report).toMatchObject({
      ok: true,
      fromVersion: 0,
      toVersion: currentSqliteSchemaVersion,
      backup: { ok: true, schemaVersion: 0 },
    });
    expect(verifySqliteMigrationBackup(backupPath)).toEqual(report.backup);
    const migrated = new sqlite.DatabaseSync(sqlitePath);
    expect(Object.values(migrated.prepare("pragma user_version").get())[0]).toBe(currentSqliteSchemaVersion);
    expect(migrated.prepare("pragma table_info(sweep_jobs)").all().map((row) => row["name"]))
      .toEqual(expect.arrayContaining(["idempotency_key", "preview_intent_hash", "binding_hash"]));
    migrated.close();
    const store = createPersistentJobStore(paths, { SWEEP_DUST_STORAGE_KIND: "sqlite" });
    store.close?.();
  });

  it("keeps the verified backup and rolls live schema back when migration validation fails", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-schema-rollback-"));
    const sqlitePath = join(dir, "state.sqlite");
    const backupPath = join(dir, "backup", "pre-migration.sqlite");
    createLegacyDatabase(sqlitePath, true);

    await expect(migrateSqliteSchemaWithVerifiedBackup(sqlitePath, backupPath)).rejects.toThrow(
      "SQLite execution reservation state is inconsistent",
    );
    expect(verifySqliteMigrationBackup(backupPath)).toMatchObject({
      ok: true,
      schemaVersion: 0,
      jobCount: 2,
    });
    const unchanged = new sqlite.DatabaseSync(sqlitePath);
    expect(Object.values(unchanged.prepare("pragma user_version").get())[0]).toBe(0);
    expect(unchanged.prepare("pragma table_info(sweep_jobs)").all().map((row) => row["name"]))
      .not.toContain("binding_hash");
    unchanged.close();
  });

  it("rejects unsupported schema versions without publishing a backup", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-schema-unsupported-"));
    const sqlitePath = join(dir, "state.sqlite");
    const backupPath = join(dir, "backup", "pre-migration.sqlite");
    createLegacyDatabase(sqlitePath);
    const db = new sqlite.DatabaseSync(sqlitePath);
    db.exec("pragma user_version = 99");
    db.close();

    await expect(migrateSqliteSchemaWithVerifiedBackup(sqlitePath, backupPath)).rejects.toMatchObject({
      message: "SQLite schema version is unsupported",
      details: { schemaVersion: 99, requiredSchemaVersion: currentSqliteSchemaVersion },
    });
    expect(existsSync(backupPath)).toBe(false);
  });
});

function createLegacyDatabase(path: string, conflicting = false): void {
  const db = new sqlite.DatabaseSync(path);
  db.exec(`
    create table sweep_jobs (
      sweep_id text primary key,
      idempotency_key text,
      preview_intent_hash text,
      status text not null,
      updated_at_unix_seconds integer not null,
      job_json text not null
    );
    ${conflicting ? `
      insert into sweep_jobs values
        ('legacy-1', 'duplicate', 'duplicate-preview', 'queued', 1, '{}'),
        ('legacy-2', 'duplicate', 'duplicate-preview', 'running', 2, '{}');
    ` : ""}
  `);
  db.close();
}

function storagePaths(root: string, sqlitePath: string) {
  return {
    statePath: join(root, "state.json"),
    jobLogPath: join(root, "jobs.jsonl"),
    auditLogPath: join(root, "audit.jsonl"),
    sqlitePath,
  };
}
