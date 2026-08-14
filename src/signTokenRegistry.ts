import "./loadDotenv.js";

import { formatCliError } from "./cli/errorOutput.js";
import { runTokenRegistrySignerCli } from "./cli/tokenRegistrySigner.js";

try {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    process.stdout.write([
      "Usage: npm.cmd run registry:sign -- [options]",
      "",
      "Options:",
      "  --registry <path>",
      "  --signature <path>",
      "  --private-key <path>",
      "  -h, --help",
      "",
      "Help exits before reading private keys or writing signatures.",
      "",
    ].join("\n"));
  } else {
    console.log(runTokenRegistrySignerCli());
  }
} catch (error) {
  console.error(JSON.stringify(formatCliError(error), null, 2));
  process.exitCode = 1;
}
