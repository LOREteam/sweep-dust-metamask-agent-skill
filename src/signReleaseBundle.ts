import { formatCliError } from "./cli/errorOutput.js";
import { runReleaseBundleSignerCli } from "./cli/releaseBundleSignature.js";

try {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    process.stdout.write([
      "Usage: npm.cmd run release:sign-bundle -- [options]",
      "       npm.cmd run skill:sign-package -- [options]",
      "",
      "Options:",
      "  --bundle <path>",
      "  --signature <path>",
      "  --private-key <path>",
      "  -h, --help",
      "",
      "Help exits before reading private keys or writing signatures.",
      "",
    ].join("\n"));
  } else {
    process.stdout.write(runReleaseBundleSignerCli());
  }
} catch (error) {
  process.stdout.write(`${JSON.stringify(formatCliError(error), null, 2)}\n`);
  process.exitCode = 1;
}
