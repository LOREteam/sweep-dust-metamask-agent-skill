import "./loadDotenv.js";

import { runTokenCurationEvidenceCli } from "./cli/tokenCurationEvidence.js";

try {
  console.log(runTokenCurationEvidenceCli());
} catch (error) {
  console.error(JSON.stringify({
    ok: false,
    code: error instanceof Error && "code" in error ? error.code : "TOKEN_CURATION_EVIDENCE_FAILED",
    message: error instanceof Error ? error.message : "Unknown token curation evidence review failure",
  }, null, 2));
  process.exitCode = 1;
}
