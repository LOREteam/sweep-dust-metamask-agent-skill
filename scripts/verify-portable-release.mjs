import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { buildReleaseBundle } from "../dist/src/cli/releaseBundle.js";
import { verifyReleaseBundle } from "../dist/src/cli/releaseBundleVerifier.js";
import {
  buildSkillPackage,
  verifySkillPackage,
} from "../dist/src/cli/skillPackage.js";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outputDir = mkdtempSync(join(tmpdir(), "sweep dust portable release-"));
const generatedAtUnixSeconds = 1_700_000_000;
const evidenceOutputPath = readArgument("--evidence-out");
const osLabel = readArgument("--os-label");
const nodeLabel = readArgument("--node-label");
let report;

try {
  const skillPackage = buildSkillPackage({
    rootDir,
    outputDir,
    generatedAtUnixSeconds,
  });
  const skillVerification = verifySkillPackage({
    packageDir: skillPackage.packagePath,
    reviewedRootDir: rootDir,
  });
  if (!skillVerification.ok) {
    throw new Error("portable Skill package verification failed");
  }

  const releaseBundle = buildReleaseBundle({
    rootDir,
    outputDir,
    generatedAtUnixSeconds,
  });
  const releaseVerification = verifyReleaseBundle({
    bundleDir: releaseBundle.packagePath,
    reviewedRootDir: rootDir,
  });
  if (!releaseVerification.ok) {
    throw new Error("portable release bundle verification failed");
  }

  const releaseManifestBytes = readFileSync(releaseBundle.manifestPath);
  const releaseManifest = JSON.parse(releaseManifestBytes.toString("utf8"));
  const manifestFiles = assertManifestFiles(releaseManifest);
  const manifestSha256 = sha256(releaseManifestBytes);
  const sbomDigestSha256 = manifestFileSha256(manifestFiles, "sbom.cdx.json");
  const skillPackageDigestSha256 = manifestFileSha256(
    manifestFiles,
    "skills/sweep-dust/runtime/runtime-manifest.json",
  );
  const sourceDigestSha256 = sha256(Buffer.from(JSON.stringify(
    manifestFiles
      .filter((file) => file.path !== "sbom.cdx.json")
      .map((file) => ({ byteLength: file.byteLength, path: file.path, sha256: file.sha256 })),
  ), "utf8"));

  if (evidenceOutputPath || osLabel || nodeLabel) {
    if (!evidenceOutputPath || !osLabel || !nodeLabel) {
      throw new Error("portable evidence requires --evidence-out, --os-label, and --node-label together");
    }
    assertRuntimeLabels(osLabel, nodeLabel);
    const evidence = {
      schemaVersion: 1,
      kind: "portable-release-run-evidence",
      manifestSha256,
      manifestByteLength: releaseManifestBytes.byteLength,
      bundleFileCount: releaseBundle.fileCount,
      run: {
        os: osLabel,
        nodeVersion: nodeLabel,
        status: "pass",
        sourceDigestSha256,
        releaseBundleDigestSha256: manifestSha256,
        sbomDigestSha256,
        skillPackageDigestSha256,
        checks: [
          "build",
          "full-offline-tests",
          "launcher",
          "permissions",
          "release-bundle-verification",
          "security-audit",
          "skill-package-verification",
        ],
      },
    };
    const resolvedEvidencePath = resolve(evidenceOutputPath);
    mkdirSync(dirname(resolvedEvidencePath), { recursive: true });
    writeFileSync(resolvedEvidencePath, `${JSON.stringify(evidence, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
  }

  report = {
    ok: true,
    platform: process.platform,
    nodeMajor: Number(process.versions.node.split(".")[0]),
    skillFileCount: skillPackage.fileCount,
    releaseFileCount: releaseBundle.fileCount,
    skillCheckCount: skillVerification.checks.length,
    releaseCheckCount: releaseVerification.checks.length,
    temporaryArtifactsRemoved: true,
  };
} finally {
  rmSync(outputDir, { recursive: true, force: true });
}

process.stdout.write(`${JSON.stringify(report)}\n`);

function readArgument(name) {
  const args = process.argv.slice(2);
  const indexes = args.reduce((output, value, index) => (
    value === name ? [...output, index] : output
  ), []);
  if (indexes.length === 0) {
    return undefined;
  }
  const value = args[indexes[0] + 1];
  if (indexes.length !== 1 || !value || value.startsWith("--")) {
    throw new Error(`${name} requires exactly one value`);
  }
  return value;
}

function assertManifestFiles(manifest) {
  if (!manifest || typeof manifest !== "object" || !Array.isArray(manifest.files)) {
    throw new Error("portable release manifest files are invalid");
  }
  for (const file of manifest.files) {
    if (
      !file || typeof file !== "object" ||
      typeof file.path !== "string" ||
      typeof file.byteLength !== "number" ||
      typeof file.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/u.test(file.sha256)
    ) {
      throw new Error("portable release manifest file entry is invalid");
    }
  }
  return manifest.files;
}

function manifestFileSha256(files, path) {
  const matches = files.filter((file) => file.path === path);
  if (matches.length !== 1) {
    throw new Error(`portable release manifest must contain exactly one ${path}`);
  }
  return matches[0].sha256;
}

function assertRuntimeLabels(requestedOs, requestedNode) {
  const expectedOs = { darwin: "macos-latest", linux: "ubuntu-latest", win32: "windows-latest" }[process.platform];
  if (requestedOs !== expectedOs) {
    throw new Error("portable evidence OS label does not match the runtime");
  }
  const runtimeNode = process.versions.node;
  const nodeMatches = requestedNode === "22.18.0"
    ? runtimeNode === "22.18.0"
    : requestedNode === "24" && runtimeNode.startsWith("24.");
  if (!nodeMatches) {
    throw new Error("portable evidence Node label does not match the runtime");
  }
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}
