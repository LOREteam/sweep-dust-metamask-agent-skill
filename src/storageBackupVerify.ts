import "./loadDotenv.js";

import { basename } from "node:path";

import { formatCliErrorJson } from "./cli/errorOutput.js";
import { SweepDustError } from "./domain/errors.js";
import { localStateOptionsFromEnv } from "./storage/localState.js";
import { verifySqliteBackup } from "./storage/sqliteStores.js";

try {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(storageBackupVerifyHelp());
    process.exit(0);
  }
  const input = requiredInputArgument(args);
  const report = verifySqliteBackup(input, localStateOptionsFromEnv(process.env));
  process.stdout.write(`${JSON.stringify({
    ...report,
    backupFileName: basename(input),
    verifiedAtUnixSeconds: Math.floor(Date.now() / 1_000),
  }, null, 2)}\n`);
} catch (error) {
  process.stdout.write(formatCliErrorJson(error));
  process.exitCode = 1;
}

function storageBackupVerifyHelp(): string {
  return [
    "Usage: npm.cmd run storage:verify-backup -- --input <path>",
    "",
    "Options:",
    "  --input <path>  Verify this SQLite backup.",
    "  -h, --help      Print this help without reading storage.",
    "",
  ].join("\n");
}

function requiredInputArgument(args: string[]): string {
  if (args.length !== 2 || args[0] !== "--input" || !args[1]?.trim()) {
    throw new SweepDustError(
      "SQLite backup verification requires --input <path>",
      "INVARIANT_FAILED",
      { field: "input" },
    );
  }
  return args[1].trim();
}
