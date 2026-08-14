import type { CommandResult } from "./commandRunner.js";

const knownWindowsShutdownAssertion =
  /^Assertion failed: !\(handle->flags & UV_HANDLE_CLOSING\), file src\\win\\async\.c, line [1-9]\d{0,3}\s*$/u;
const readOnlyFailureDiagnostic = /(?:^|\r?\n)\s*(?:ok:\s*false\b|error:|request failed\b|fetch failed\b|not authenticated\b|unauthenticated\b|auth_error\b)/imu;

export function normalizeSuccessfulReadOnlyCommandResult(result: CommandResult): CommandResult {
  const stderrLines = result.stderr.split(/\r?\n/u).filter((line) => line.trim());
  const hasKnownWindowsShutdownAssertion = knownWindowsShutdownAssertion.test(result.stderr) ||
    knownWindowsShutdownAssertion.test(stderrLines.at(-1) ?? "");
  if (
    result.exitCode !== 0 &&
    hasKnownWindowsShutdownAssertion &&
    result.stdout.split(/\r?\n/u, 1)[0] === "ok: true" &&
    !readOnlyFailureDiagnostic.test(result.stderr)
  ) {
    return { ...result, stderr: "", exitCode: 0 };
  }
  return result;
}
