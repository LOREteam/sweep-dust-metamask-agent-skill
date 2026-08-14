import { formatCliError } from "./cli/errorOutput.js";
import { runReleaseBundleSignatureVerifierCli } from "./cli/releaseBundleSignature.js";

try {
  process.stdout.write(runReleaseBundleSignatureVerifierCli());
} catch (error) {
  process.stdout.write(`${JSON.stringify(formatCliError(error), null, 2)}\n`);
  process.exitCode = 1;
}
