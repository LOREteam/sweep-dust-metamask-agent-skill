import { buildReleaseReadinessReport } from "./cli/releaseReadiness.js";

const args = process.argv.slice(2);
const structuralOnly = args.includes("--structural-only");
if (args.some((arg) => arg !== "--structural-only")) {
  throw new Error("Unknown release:check argument");
}
const report = buildReleaseReadinessReport({
  requireLiveCanaryEvidence: !structuralOnly,
});
console.log(JSON.stringify(report, null, 2));
process.exitCode = report.ok ? 0 : 1;
