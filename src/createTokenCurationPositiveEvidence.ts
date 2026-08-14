import "./loadDotenv.js";

import { runTokenCurationPositiveEvidenceCli } from "./cli/tokenCurationPositiveEvidence.js";

try {
  console.log(runTokenCurationPositiveEvidenceCli());
} catch (error) {
  console.error(JSON.stringify({
    ok: false,
    code: error instanceof Error && "code" in error ? error.code : "TOKEN_CURATION_POSITIVE_EVIDENCE_FAILED",
    message: error instanceof Error ? error.message : "Unknown token curation positive evidence failure",
  }, null, 2));
  process.exitCode = 1;
}
