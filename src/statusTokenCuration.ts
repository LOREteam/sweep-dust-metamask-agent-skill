import { runTokenCurationStatusCli } from "./cli/tokenCurationStatus.js";

try {
  console.log(runTokenCurationStatusCli());
} catch (error) {
  console.error(JSON.stringify({
    ok: false,
    code: error instanceof Error && "code" in error ? error.code : "TOKEN_CURATION_STATUS_FAILED",
    message: error instanceof Error ? error.message : String(error),
  }, null, 2));
  process.exitCode = 1;
}
