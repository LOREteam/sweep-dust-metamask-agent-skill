import { formatCliErrorJson } from "./cli/errorOutput.js";
import { localStateOptionsFromEnv } from "./storage/localState.js";
import { pruneSqliteStorage } from "./storage/sqliteStores.js";

try {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write([
      "Usage: npm.cmd run storage:prune -- --input <state.sqlite> [options]",
      "",
      "Options:",
      "  --apply                    Apply the plan. Omit for dry-run.",
      "  --backup <new.sqlite>      Required with --apply; verified before deletion.",
      "  --older-than-days <days>   Terminal age threshold (default: 90).",
      "  --retain-terminal <count>  Always retain newest terminal jobs (default: 100).",
      "  --max-delete <count>       Bounded deletions per run, 1..1000 (default: 1000).",
      "  -h, --help                 Print help without reading storage.",
      "",
    ].join("\n"));
  } else {
    await import("./loadDotenv.js");
    const input = requiredValue(args, "--input");
    const apply = args.includes("--apply");
    const backupPath = optionalValue(args, "--backup");
    const report = await pruneSqliteStorage(input, {
      nowUnixSeconds: Math.floor(Date.now() / 1_000),
      olderThanSeconds: integerValue(args, "--older-than-days", 90) * 86_400,
      retainTerminalCount: integerValue(args, "--retain-terminal", 100),
      maxDeleteCount: integerValue(args, "--max-delete", 1_000),
      apply,
      ...(backupPath ? { backupPath } : {}),
    }, localStateOptionsFromEnv(process.env));
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  }
} catch (error) {
  process.stdout.write(formatCliErrorJson(error));
  process.exitCode = 1;
}

function requiredValue(args: string[], flag: string): string {
  const value = optionalValue(args, flag);
  if (!value) {
    throw new Error(`${flag} is required`);
  }
  return value;
}

function optionalValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  const value = index >= 0 ? args[index + 1] : undefined;
  return value && !value.startsWith("--") ? value : undefined;
}

function integerValue(args: string[], flag: string, fallback: number): number {
  const value = optionalValue(args, flag);
  if (value === undefined) {
    return fallback;
  }
  if (!/^\d+$/u.test(value)) {
    throw new Error(`${flag} must be a non-negative integer`);
  }
  return Number(value);
}
