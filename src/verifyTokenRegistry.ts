import "./loadDotenv.js";

import { formatCliError } from "./cli/errorOutput.js";
import { runTokenRegistryVerifierCli } from "./cli/tokenRegistryVerifier.js";

try {
  console.log(runTokenRegistryVerifierCli());
} catch (error) {
  console.error(JSON.stringify(formatCliError(error), null, 2));
  process.exitCode = 1;
}
