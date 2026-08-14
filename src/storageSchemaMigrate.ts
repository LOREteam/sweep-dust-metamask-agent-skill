import { formatCliErrorJson } from "./cli/errorOutput.js";
import { migrateSqliteSchemaWithVerifiedBackup } from "./storage/sqliteStores.js";

try {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write([
      "Usage: npm.cmd run storage:schema-migrate -- --input <state.sqlite> --backup <new-backup.sqlite>",
      "",
      "Creates and verifies a new pre-migration backup, then upgrades the live schema in one exclusive transaction.",
      "The backup path must not exist. Stop the backend before running this command.",
      "",
    ].join("\n"));
  } else {
    const input = requiredValue(args, "--input");
    const backup = requiredValue(args, "--backup");
    const report = await migrateSqliteSchemaWithVerifiedBackup(input, backup);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  }
} catch (error) {
  process.stdout.write(formatCliErrorJson(error));
  process.exitCode = 1;
}

function requiredValue(args: string[], flag: string): string {
  const index = args.indexOf(flag);
  const value = index >= 0 ? args[index + 1] : undefined;
  if (!value || value.startsWith("--")) {
    throw new Error(`${flag} is required`);
  }
  return value;
}
