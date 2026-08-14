import "./loadDotenv.js";

import { runTokenCurationPrepareCli } from "./cli/tokenCurationPrepare.js";

try {
  console.log(runTokenCurationPrepareCli());
} catch (error) {
  console.error(JSON.stringify({
    ok: false,
    code: error instanceof Error && "code" in error ? error.code : "TOKEN_CURATION_PREPARE_FAILED",
    message: error instanceof Error ? error.message : "Unknown token curation prepare failure",
  }, null, 2));
  process.exitCode = 1;
}
