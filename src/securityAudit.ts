import { runSecurityAuditCli } from "./cli/securityAudit.js";
import { formatCliErrorJson } from "./cli/errorOutput.js";

try {
  const output = runSecurityAuditCli();
  process.stdout.write(output);
  process.exitCode = JSON.parse(output).ok === true ? 0 : 1;
} catch (error) {
  process.stdout.write(formatCliErrorJson(error));
  process.exitCode = 1;
}
