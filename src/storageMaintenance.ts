import "./loadDotenv.js";

import { formatCliErrorJson } from "./cli/errorOutput.js";
import { defaultStorageMaintenancePaths, runStorageMaintenance } from "./storage/storageMaintenance.js";

try {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(storageMaintenanceHelpText());
  } else {
    const apply = args.includes("--apply");
    const checkpointSqlite = args.includes("--checkpoint-sqlite");
    const hardenPrivateAcl = args.includes("--harden-private-acl");
    const report = runStorageMaintenance(defaultStorageMaintenancePaths(process.env), process.env, {
      apply,
      checkpointSqlite,
      hardenPrivateAcl,
    });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    process.exitCode = report.ok ? 0 : 1;
  }
} catch (error) {
  process.stdout.write(formatCliErrorJson(error));
  process.exitCode = 1;
}

function storageMaintenanceHelpText(): string {
  return [
    "Usage: npm.cmd run storage:migrate -- [options]",
    "",
    "Options:",
    "  --apply                 Apply planned migrations. Omit for a dry run.",
    "  --checkpoint-sqlite     Request a bounded SQLite WAL checkpoint.",
    "  --harden-private-acl    Restrict and verify the storage directory ACL.",
    "  -h, --help              Print this help without reading or modifying storage.",
    "",
  ].join("\n");
}
