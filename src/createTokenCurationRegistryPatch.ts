import "./loadDotenv.js";

import { runTokenCurationRegistryPatchCli } from "./cli/tokenCurationRegistryPatch.js";

try {
  console.log(runTokenCurationRegistryPatchCli());
} catch (error) {
  console.error(JSON.stringify({
    ok: false,
    code: error instanceof Error && "code" in error ? error.code : "TOKEN_CURATION_REGISTRY_PATCH_FAILED",
    message: error instanceof Error ? error.message : "Unknown token curation registry patch failure",
  }, null, 2));
  process.exitCode = 1;
}
