import "./loadDotenv.js";

import { runTokenCurationDraftCli } from "./cli/tokenCurationDraft.js";

try {
  console.log(runTokenCurationDraftCli());
} catch (error) {
  console.error(JSON.stringify({
    ok: false,
    code: error instanceof Error && "code" in error ? error.code : "TOKEN_CURATION_DRAFT_FAILED",
    message: error instanceof Error ? error.message : "Unknown token curation draft failure",
  }, null, 2));
  process.exitCode = 1;
}
