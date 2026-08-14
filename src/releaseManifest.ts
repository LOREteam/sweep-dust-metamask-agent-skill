import { runReleaseManifestCli } from "./cli/releaseManifest.js";
import { formatCliErrorJson } from "./cli/errorOutput.js";

try {
  process.stdout.write(runReleaseManifestCli());
} catch (error) {
  process.stdout.write(formatCliErrorJson(error));
  process.exitCode = 1;
}
