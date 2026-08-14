import "./loadDotenv.js";

import { randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";

import { formatCliErrorJson } from "./cli/errorOutput.js";
import { SweepDustError } from "./domain/errors.js";
import { localStateOptionsFromEnv } from "./storage/localState.js";
import { createVerifiedSqliteBackup } from "./storage/sqliteStores.js";
import { defaultStorageMaintenancePaths } from "./storage/storageMaintenance.js";

try {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(storageBackupHelp());
    process.exit(0);
  }
  const output = optionalOutputArgument(args);
  const paths = defaultStorageMaintenancePaths(process.env);
  const sqlitePath = paths.sqlitePath;
  const backupPath = output ?? join(
    process.env["SWEEP_DUST_SQLITE_BACKUP_DIR"]?.trim() || join(dirname(sqlitePath), "backups"),
    `state-${Math.floor(Date.now() / 1_000)}-${randomUUID()}.sqlite`,
  );
  const report = await createVerifiedSqliteBackup(
    sqlitePath,
    backupPath,
    localStateOptionsFromEnv(process.env),
  );
  process.stdout.write(`${JSON.stringify({
    ...report,
    backupFileName: basename(backupPath),
    createdAtUnixSeconds: Math.floor(Date.now() / 1_000),
  }, null, 2)}\n`);
} catch (error) {
  process.stdout.write(formatCliErrorJson(error));
  process.exitCode = 1;
}

function storageBackupHelp(): string {
  return [
    "Usage: npm.cmd run storage:backup -- [--output <path>]",
    "",
    "Options:",
    "  --output <path>  Write the verified SQLite backup to this path.",
    "  -h, --help       Print this help without reading or writing storage.",
    "",
  ].join("\n");
}

function optionalOutputArgument(args: string[]): string | undefined {
  if (args.length === 0) {
    return undefined;
  }
  if (args.length !== 2 || args[0] !== "--output" || !args[1]?.trim()) {
    throw new SweepDustError(
      "SQLite backup accepts only an optional --output <path> argument",
      "INVARIANT_FAILED",
      { field: "output" },
    );
  }
  return args[1].trim();
}
