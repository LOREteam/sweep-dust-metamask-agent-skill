import "./loadDotenv.js";

import { runTokenCurationEvidenceTemplateCli } from "./cli/tokenCurationEvidenceTemplate.js";

try {
  console.log(runTokenCurationEvidenceTemplateCli());
} catch (error) {
  console.error(JSON.stringify({
    ok: false,
    code: error instanceof Error && "code" in error ? error.code : "TOKEN_CURATION_EVIDENCE_TEMPLATE_FAILED",
    message: error instanceof Error ? error.message : "Unknown token curation evidence template failure",
  }, null, 2));
  process.exitCode = 1;
}
