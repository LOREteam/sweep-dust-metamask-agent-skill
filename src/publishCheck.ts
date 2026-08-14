import { formatCliError } from "./cli/errorOutput.js";
import { runPublishCheckCli } from "./cli/publishCheck.js";

try {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    process.stdout.write([
      "Usage: npm.cmd run publish:check -- --bundle <path> --signature <path> --public-key <path>",
      "",
      "Trust and revocation fingerprints are compiled into the application; environment overrides are not supported.",
      "",
    ].join("\n"));
  } else {
    process.stdout.write(runPublishCheckCli());
  }
} catch (error) {
  process.stdout.write(`${JSON.stringify(formatCliError(error), null, 2)}\n`);
  process.exitCode = 1;
}
