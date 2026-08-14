import { formatCliError } from "./cli/errorOutput.js";
import { runReleaseBundleVerifyCli } from "./cli/releaseBundleVerifier.js";

try {
  const output = runReleaseBundleVerifyCli();
  process.stdout.write(output);
  process.exitCode = JSON.parse(output).ok === true ? 0 : 1;
} catch (error) {
  process.stdout.write(`${JSON.stringify(formatCliError(error), null, 2)}\n`);
  process.exitCode = 1;
}
