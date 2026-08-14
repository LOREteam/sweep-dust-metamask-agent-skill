import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const requiredMatrix = [
  "macos-latest/22.18.0",
  "macos-latest/24",
  "ubuntu-latest/22.18.0",
  "ubuntu-latest/24",
  "windows-latest/22.18.0",
  "windows-latest/24",
];
const requiredChecks = [
  "build",
  "full-offline-tests",
  "launcher",
  "permissions",
  "release-bundle-verification",
  "security-audit",
  "skill-package-verification",
];
const inputDir = requiredArgument("--input-dir");
const outputPath = requiredArgument("--out");
const inputEntries = readdirSync(inputDir, { withFileTypes: true })
  .filter((entry) => entry.name.endsWith(".json"));
if (inputEntries.length !== 6 || inputEntries.some((entry) => !entry.isFile() || entry.isSymbolicLink())) {
  throw new Error("portable evidence requires exactly six regular JSON files");
}

let binding;
const runs = [];
for (const entry of inputEntries.sort((left, right) => left.name.localeCompare(right.name))) {
  const path = resolve(inputDir, entry.name);
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size < 2 || stat.size > 64 * 1024) {
    throw new Error("portable evidence input file identity is unsafe");
  }
  const record = JSON.parse(readFileSync(path, "utf8"));
  assertExactKeys(record, [
    "bundleFileCount", "kind", "manifestByteLength", "manifestSha256", "run", "schemaVersion",
  ]);
  if (
    record.schemaVersion !== 1 || record.kind !== "portable-release-run-evidence" ||
    !isSha256(record.manifestSha256) || !Number.isSafeInteger(record.manifestByteLength) ||
    record.manifestByteLength <= 0 || !Number.isSafeInteger(record.bundleFileCount) || record.bundleFileCount <= 0
  ) {
    throw new Error("portable evidence binding is invalid");
  }
  const nextBinding = `${record.manifestSha256}/${record.manifestByteLength}/${record.bundleFileCount}`;
  binding ??= nextBinding;
  if (binding !== nextBinding) {
    throw new Error("portable evidence runs do not bind the same release bundle");
  }
  assertRun(record.run, record.manifestSha256);
  runs.push(record.run);
}

const identities = runs.map((run) => `${run.os}/${run.nodeVersion}`).sort();
if (identities.join("\n") !== requiredMatrix.join("\n")) {
  throw new Error("portable evidence does not contain the exact OS and Node matrix");
}
const sourceDigests = new Set(runs.map((run) => run.sourceDigestSha256));
const sbomDigests = new Set(runs.map((run) => run.sbomDigestSha256));
const skillDigests = new Set(runs.map((run) => run.skillPackageDigestSha256));
if (sourceDigests.size !== 1 || sbomDigests.size !== 1 || skillDigests.size !== 1) {
  throw new Error("portable evidence artifacts are not reproducible across the matrix");
}

const [manifestSha256, manifestByteLength, bundleFileCount] = binding.split("/");
const payload = {
  schemaVersion: 1,
  kind: "cross-platform-runtime-evidence",
  manifestSha256,
  manifestByteLength: Number(manifestByteLength),
  bundleFileCount: Number(bundleFileCount),
  runs: runs.sort((left, right) => `${left.os}/${left.nodeVersion}`.localeCompare(`${right.os}/${right.nodeVersion}`)),
};
const resolvedOutput = resolve(outputPath);
mkdirSync(dirname(resolvedOutput), { recursive: true });
writeFileSync(resolvedOutput, `${JSON.stringify(payload, null, 2)}\n`, {
  encoding: "utf8", flag: "wx", mode: 0o600,
});
process.stdout.write(`${JSON.stringify({ ok: true, runCount: 6 })}\n`);

function assertRun(run, manifestSha256) {
  assertExactKeys(run, [
    "checks", "nodeVersion", "os", "releaseBundleDigestSha256", "sbomDigestSha256",
    "skillPackageDigestSha256", "sourceDigestSha256", "status",
  ]);
  if (
    typeof run.os !== "string" || typeof run.nodeVersion !== "string" || run.status !== "pass" ||
    !isSha256(run.sourceDigestSha256) || run.releaseBundleDigestSha256 !== manifestSha256 ||
    !isSha256(run.sbomDigestSha256) || !isSha256(run.skillPackageDigestSha256) ||
    !Array.isArray(run.checks) || [...run.checks].sort().join("\n") !== requiredChecks.join("\n")
  ) {
    throw new Error("portable evidence run is incomplete or invalid");
  }
}

function requiredArgument(name) {
  const args = process.argv.slice(2);
  const indexes = args.flatMap((value, index) => value === name ? [index] : []);
  if (indexes.length !== 1 || !args[indexes[0] + 1] || args[indexes[0] + 1].startsWith("--")) {
    throw new Error(`${name} requires exactly one value`);
  }
  return args[indexes[0] + 1];
}

function assertExactKeys(value, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).sort().join("\n") !== [...keys].sort().join("\n")) {
    throw new Error("portable evidence schema is invalid");
  }
}

function isSha256(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
}
