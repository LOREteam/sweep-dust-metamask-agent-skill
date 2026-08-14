import "./loadDotenv.js";

import { basename } from "node:path";

import { formatCliErrorJson } from "./cli/errorOutput.js";
import { SweepDustError } from "./domain/errors.js";
import { localStateOptionsFromEnv } from "./storage/localState.js";
import { restoreVerifiedSqliteBackupDrill } from "./storage/sqliteStores.js";

try {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(storageRestoreDrillHelp());
    process.exit(0);
  }
  const { input, target } = restoreArguments(args);
  const report = restoreVerifiedSqliteBackupDrill(
    input,
    target,
    localStateOptionsFromEnv(process.env),
  );
  process.stdout.write(`${JSON.stringify({
    ...report,
    restored: true,
    activated: false,
    targetFileName: basename(target),
    verifiedAtUnixSeconds: Math.floor(Date.now() / 1_000),
  }, null, 2)}\n`);
} catch (error) {
  process.stdout.write(formatCliErrorJson(error));
  process.exitCode = 1;
}

function storageRestoreDrillHelp(): string {
  return [
    "Usage: npm.cmd run storage:restore-drill -- --input <backup> --target <new-path>",
    "",
    "Copies and verifies a reviewed backup at a new target. It never overwrites",
    "an existing file and never activates or replaces the configured live database.",
    "",
    "Options:",
    "  --input <backup>   Reviewed SQLite backup to restore.",
    "  --target <path>    New SQLite drill target; it must not already exist.",
    "  -h, --help         Print this help without reading or writing storage.",
    "",
  ].join("\n");
}

function restoreArguments(args: string[]): { input: string; target: string } {
  if (args.length !== 4) {
    throw restoreArgumentsError();
  }
  const values = new Map<string, string>();
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    const value = args[index + 1]?.trim();
    if ((key !== "--input" && key !== "--target") || !value || values.has(key)) {
      throw restoreArgumentsError();
    }
    values.set(key, value);
  }
  const input = values.get("--input");
  const target = values.get("--target");
  if (!input || !target) {
    throw restoreArgumentsError();
  }
  return { input, target };
}

function restoreArgumentsError(): SweepDustError {
  return new SweepDustError(
    "SQLite restore drill requires --input <backup> and --target <new-path>",
    "INVARIANT_FAILED",
    { fields: ["input", "target"] },
  );
}
