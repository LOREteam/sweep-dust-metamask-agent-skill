import "./loadDotenv.js";

import { runTokenCurationProviderEvidenceCli } from "./cli/tokenCurationProviderEvidence.js";

try {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    process.stdout.write([
      "Usage: npm.cmd run curation:provider-evidence -- [options]",
      "",
      "Options:",
      "  --draft <path>",
      "  --output <path>",
      "  --preflight",
      "  --allow-external-token-address-lookup",
      "  -h, --help",
      "",
      "Help exits before reading drafts, writing artifacts, or contacting providers.",
      "",
    ].join("\n"));
  } else {
    console.log(await runTokenCurationProviderEvidenceCli());
  }
} catch (error) {
  console.error(JSON.stringify({
    ok: false,
    code: error instanceof Error && "code" in error ? error.code : "TOKEN_CURATION_PROVIDER_EVIDENCE_FAILED",
    message: error instanceof Error ? error.message : "Unknown token curation provider evidence failure",
  }, null, 2));
  process.exitCode = 1;
}
