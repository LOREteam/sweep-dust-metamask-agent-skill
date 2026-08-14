import { buildReleaseSbomText } from "./cli/releaseSbom.js";
import { formatCliErrorJson } from "./cli/errorOutput.js";

try {
  const rawTimestamp = process.env["SOURCE_DATE_EPOCH"];
  const generatedAtUnixSeconds = rawTimestamp === undefined
    ? Math.floor(Date.now() / 1_000)
    : Number(rawTimestamp);
  if (!Number.isSafeInteger(generatedAtUnixSeconds) || generatedAtUnixSeconds < 0) {
    throw new Error("SOURCE_DATE_EPOCH must be a non-negative integer in Unix seconds");
  }
  process.stdout.write(buildReleaseSbomText({ rootDir: ".", generatedAtUnixSeconds }));
} catch (error) {
  process.stdout.write(formatCliErrorJson(error));
  process.exitCode = 1;
}
