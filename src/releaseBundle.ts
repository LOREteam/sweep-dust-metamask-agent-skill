import { runReleaseBundleCli } from "./cli/releaseBundle.js";
import { formatCliError } from "./cli/errorOutput.js";

try {
  process.stdout.write(runReleaseBundleCli());
} catch (error) {
  process.stdout.write(`${JSON.stringify(formatCliError(error), null, 2)}\n`);
  process.exitCode = 1;
}
