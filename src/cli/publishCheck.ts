import { createHash, createPublicKey, verify } from "node:crypto";
import { join } from "node:path";

import {
  revokedReleasePublisherFingerprintsSha256,
  revokedReleaseEvidenceFingerprintsSha256,
  trustedCrossPlatformEvidenceFingerprintsSha256,
  trustedIndependentReviewFingerprintsSha256,
  trustedReleasePublisherFingerprintsSha256,
} from "../config/releasePublisherTrust.js";
import { SweepDustError } from "../domain/errors.js";
import { readBoundedRegularFile } from "../storage/boundedFile.js";
import {
  releaseArtifactExecutionMode,
  releaseArtifactRequiresExternalAgentWalletAuthority,
} from "./releaseManifest.js";
import { verifyReleaseBundleSignature } from "./releaseBundleSignature.js";

const maxPublisherPublicKeyBytes = 64 * 1024;
const maxReleaseManifestBytes = 4 * 1024 * 1024;
const maxPublicationAttestationBytes = 512 * 1024;
const fingerprintPattern = /^[a-f0-9]{64}$/u;
const requiredMatrix = [
  "macos-latest/22.18.0",
  "macos-latest/24",
  "ubuntu-latest/22.18.0",
  "ubuntu-latest/24",
  "windows-latest/22.18.0",
  "windows-latest/24",
] as const;
const requiredMatrixChecks = [
  "build",
  "full-offline-tests",
  "launcher",
  "permissions",
  "release-bundle-verification",
  "security-audit",
  "skill-package-verification",
] as const;

export interface PublishCheckCliInput {
  argv?: string[];
}

export interface PublishCheckResult {
  ok: true;
  artifactType: "release-bundle";
  executionMode: typeof releaseArtifactExecutionMode;
  requiresExternalAgentWalletAuthority: typeof releaseArtifactRequiresExternalAgentWalletAuthority;
  alg: "ed25519";
  manifestSha256: string;
  manifestByteLength: number;
  bundleFileCount: number;
  publisherFingerprintSha256: string;
  independentReviewFingerprintSha256: string;
  crossPlatformEvidenceFingerprintSha256: string;
  crossPlatformRunCount: 6;
}

export function runPublishCheckCli(input: PublishCheckCliInput = {}): string {
  assertCompiledPublisherPolicy();
  const args = parseArgs(input.argv ?? process.argv.slice(2));
  const publicKeyPem = readPublicKey(args.publicKeyPath);
  const verified = verifyReleaseBundleSignature({
    bundleDir: args.bundleDir,
    publicKeyPem,
    ...(args.signaturePath ? { signaturePath: args.signaturePath } : {}),
    ...(args.reviewedRootDir ? { reviewedRootDir: args.reviewedRootDir } : {}),
  });

  if (revokedReleasePublisherFingerprintsSha256.includes(verified.publicKeyFingerprint)) {
    throw publishFailure("Release publisher key is revoked");
  }
  if (!trustedReleasePublisherFingerprintsSha256.includes(verified.publicKeyFingerprint)) {
    throw publishFailure("Release publisher key is not trusted");
  }

  const claim = readExactPublicationClaim(
    args.bundleDir,
    verified.manifestSha256,
    verified.manifestByteLength,
  );
  if (
    claim.executionMode !== releaseArtifactExecutionMode ||
    claim.requiresExternalAgentWalletAuthority !== releaseArtifactRequiresExternalAgentWalletAuthority
  ) {
    throw publishFailure(
      `Published release bundle must declare ${releaseArtifactExecutionMode} and require external Agent Wallet authority`,
    );
  }
  assertPublicationEvidenceArgs(args);

  const review = verifyPublicationAttestation(
    args.independentReviewPath,
    args.independentReviewPublicKeyPath,
    trustedIndependentReviewFingerprintsSha256,
    "independent review",
  );
  if (review.fingerprint === verified.publicKeyFingerprint) {
    throw publishFailure("Independent review signer must differ from the release publisher");
  }
  assertIndependentReviewPayload(review.payload, verified);

  const matrix = verifyPublicationAttestation(
    args.crossPlatformEvidencePath,
    args.crossPlatformPublicKeyPath,
    trustedCrossPlatformEvidenceFingerprintsSha256,
    "cross-platform evidence",
  );
  if (
    matrix.fingerprint === verified.publicKeyFingerprint ||
    matrix.fingerprint === review.fingerprint
  ) {
    throw publishFailure("Cross-platform evidence signer must be independent from publisher and reviewer");
  }
  const matrixPayload = assertCrossPlatformPayload(matrix.payload, verified, claim);

  const result: PublishCheckResult = {
    ok: true,
    artifactType: "release-bundle",
    executionMode: releaseArtifactExecutionMode,
    requiresExternalAgentWalletAuthority: releaseArtifactRequiresExternalAgentWalletAuthority,
    alg: verified.alg,
    manifestSha256: verified.manifestSha256,
    manifestByteLength: verified.manifestByteLength,
    bundleFileCount: verified.bundleFileCount,
    publisherFingerprintSha256: verified.publicKeyFingerprint,
    independentReviewFingerprintSha256: review.fingerprint,
    crossPlatformEvidenceFingerprintSha256: matrix.fingerprint,
    crossPlatformRunCount: matrixPayload.runs.length as 6,
  };
  return `${JSON.stringify(result, null, 2)}\n`;
}

function assertCompiledPublisherPolicy(): void {
  if (
    !compiledFingerprintsAreValid(trustedReleasePublisherFingerprintsSha256) ||
    !compiledFingerprintsAreValid(revokedReleasePublisherFingerprintsSha256) ||
    !compiledFingerprintsAreValid(trustedIndependentReviewFingerprintsSha256) ||
    !compiledFingerprintsAreValid(trustedCrossPlatformEvidenceFingerprintsSha256) ||
    !compiledFingerprintsAreValid(revokedReleaseEvidenceFingerprintsSha256)
  ) {
    throw publishFailure("Compiled release publisher trust policy is invalid");
  }
  if (trustedReleasePublisherFingerprintsSha256.length === 0) {
    throw publishFailure("No trusted release publisher fingerprint is compiled into this build");
  }
  if (
    trustedIndependentReviewFingerprintsSha256.length === 0 ||
    trustedCrossPlatformEvidenceFingerprintsSha256.length === 0
  ) {
    throw publishFailure("No trusted publication evidence fingerprints are compiled into this build");
  }
}

function compiledFingerprintsAreValid(fingerprints: readonly string[]): boolean {
  return fingerprints.every((value) => fingerprintPattern.test(value)) &&
    new Set(fingerprints).size === fingerprints.length;
}

function parseArgs(argv: string[]): {
  bundleDir: string;
  signaturePath?: string;
  publicKeyPath: string;
  reviewedRootDir?: string;
  independentReviewPath?: string;
  independentReviewPublicKeyPath?: string;
  crossPlatformEvidencePath?: string;
  crossPlatformPublicKeyPath?: string;
} {
  const allowed = new Set([
    "--bundle",
    "--signature",
    "--public-key",
    "--root",
    "--independent-review",
    "--independent-review-public-key",
    "--cross-platform-evidence",
    "--cross-platform-public-key",
  ]);
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (!flag || !allowed.has(flag) || !value || value.startsWith("--") || values.has(flag)) {
      throw publishFailure("publish:check requires unique publication and evidence path arguments");
    }
    values.set(flag, value);
  }
  if (argv.length % 2 !== 0) {
    throw publishFailure("publish:check requires unique publication and evidence path arguments");
  }
  const bundleDir = values.get("--bundle");
  const publicKeyPath = values.get("--public-key");
  const independentReviewPath = values.get("--independent-review");
  const independentReviewPublicKeyPath = values.get("--independent-review-public-key");
  const crossPlatformEvidencePath = values.get("--cross-platform-evidence");
  const crossPlatformPublicKeyPath = values.get("--cross-platform-public-key");
  if (!bundleDir || !publicKeyPath) {
    throw publishFailure("publish:check requires --bundle <path> and --public-key <path>");
  }
  const evidenceValues = [
    independentReviewPath,
    independentReviewPublicKeyPath,
    crossPlatformEvidencePath,
    crossPlatformPublicKeyPath,
  ];
  if (evidenceValues.some(Boolean) && !evidenceValues.every(Boolean)) {
    throw publishFailure("publish:check requires complete independent review and cross-platform evidence arguments");
  }
  const signaturePath = values.get("--signature");
  const reviewedRootDir = values.get("--root");
  return {
    bundleDir,
    publicKeyPath,
    ...(reviewedRootDir ? { reviewedRootDir } : {}),
    ...(independentReviewPath ? { independentReviewPath } : {}),
    ...(independentReviewPublicKeyPath ? { independentReviewPublicKeyPath } : {}),
    ...(crossPlatformEvidencePath ? { crossPlatformEvidencePath } : {}),
    ...(crossPlatformPublicKeyPath ? { crossPlatformPublicKeyPath } : {}),
    ...(signaturePath ? { signaturePath } : {}),
  };
}

function assertPublicationEvidenceArgs(args: ReturnType<typeof parseArgs>): asserts args is ReturnType<typeof parseArgs> & {
  independentReviewPath: string;
  independentReviewPublicKeyPath: string;
  crossPlatformEvidencePath: string;
  crossPlatformPublicKeyPath: string;
} {
  if (
    !args.independentReviewPath ||
    !args.independentReviewPublicKeyPath ||
    !args.crossPlatformEvidencePath ||
    !args.crossPlatformPublicKeyPath
  ) {
    throw publishFailure("publish:check requires independent review and cross-platform evidence attestations");
  }
}

function readPublicKey(path: string): string {
  try {
    return readBoundedRegularFile(path, {
      maxBytes: maxPublisherPublicKeyBytes,
      description: "release publisher public key",
    }).toString("utf8");
  } catch {
    throw publishFailure("Unable to read bounded release publisher public key");
  }
}

function readExactPublicationClaim(
  bundleDir: string,
  verifiedSha256: string,
  verifiedByteLength: number,
): {
  executionMode?: unknown;
  requiresExternalAgentWalletAuthority?: unknown;
  files?: unknown;
} {
  try {
    const bytes = readBoundedRegularFile(join(bundleDir, "release-manifest.json"), {
      maxBytes: maxReleaseManifestBytes,
      description: "release manifest",
    });
    if (
      bytes.byteLength !== verifiedByteLength ||
      createHash("sha256").update(bytes).digest("hex") !== verifiedSha256
    ) {
      throw publishFailure("Release manifest changed after publisher signature verification");
    }
    const parsed = JSON.parse(bytes.toString("utf8")) as unknown;
    return isRecord(parsed) ? {
      executionMode: parsed["executionMode"],
      requiresExternalAgentWalletAuthority: parsed["requiresExternalAgentWalletAuthority"],
      files: parsed["files"],
    } : {};
  } catch (error) {
    if (error instanceof SweepDustError) {
      throw error;
    }
    throw publishFailure("Unable to re-read the verified release publication claim");
  }
}

function verifyPublicationAttestation(
  attestationPath: string,
  publicKeyPath: string,
  trustedFingerprints: readonly string[],
  description: string,
): { fingerprint: string; payload: unknown } {
  try {
    const artifact = JSON.parse(readBoundedRegularFile(attestationPath, {
      maxBytes: maxPublicationAttestationBytes,
      description: `${description} attestation`,
    }).toString("utf8")) as unknown;
    if (!hasExactKeys(artifact, ["alg", "payloadBase64", "schemaVersion", "signature"])) {
      throw new Error("schema");
    }
    if (
      artifact["schemaVersion"] !== 1 ||
      artifact["alg"] !== "ed25519" ||
      typeof artifact["payloadBase64"] !== "string" ||
      typeof artifact["signature"] !== "string"
    ) {
      throw new Error("schema");
    }
    const payloadBytes = decodeCanonicalBase64(artifact["payloadBase64"], maxPublicationAttestationBytes);
    const signatureBytes = decodeCanonicalBase64(artifact["signature"], 64);
    if (signatureBytes.byteLength !== 64) {
      throw new Error("signature");
    }
    const publicKey = createPublicKey(readPublicKey(publicKeyPath));
    if (publicKey.asymmetricKeyType !== "ed25519") {
      throw new Error("key");
    }
    const fingerprint = createHash("sha256")
      .update(publicKey.export({ type: "spki", format: "der" }))
      .digest("hex");
    if (revokedReleaseEvidenceFingerprintsSha256.includes(fingerprint)) {
      throw publishFailure(`Release ${description} key is revoked`);
    }
    if (!trustedFingerprints.includes(fingerprint)) {
      throw publishFailure(`Release ${description} key is not trusted`);
    }
    if (!verify(null, payloadBytes, publicKey, signatureBytes)) {
      throw new Error("signature");
    }
    return { fingerprint, payload: JSON.parse(payloadBytes.toString("utf8")) as unknown };
  } catch (error) {
    if (error instanceof SweepDustError) {
      throw error;
    }
    throw publishFailure(`Unable to verify bounded ${description} attestation`);
  }
}

function assertIndependentReviewPayload(
  payload: unknown,
  verified: { manifestSha256: string; manifestByteLength: number; bundleFileCount: number },
): Record<string, unknown> {
  const keys = [
    "bundleFileCount",
    "kind",
    "manifestByteLength",
    "manifestSha256",
    "schemaVersion",
    "verdict",
  ];
  if (
    !hasExactKeys(payload, keys) ||
    payload["schemaVersion"] !== 1 ||
    payload["kind"] !== "independent-exact-bundle-review" ||
    payload["verdict"] !== "pass" ||
    !attestationMatchesBundle(payload, verified)
  ) {
    throw publishFailure("Independent review evidence does not match the exact final bundle");
  }
  return payload;
}

function assertCrossPlatformPayload(
  payload: unknown,
  verified: { manifestSha256: string; manifestByteLength: number; bundleFileCount: number },
  claim: { files?: unknown },
): { runs: unknown[] } {
  if (
    !hasExactKeys(payload, [
      "bundleFileCount",
      "kind",
      "manifestByteLength",
      "manifestSha256",
      "runs",
      "schemaVersion",
    ]) ||
    payload["schemaVersion"] !== 1 ||
    payload["kind"] !== "cross-platform-runtime-evidence" ||
    !attestationMatchesBundle(payload, verified) ||
    !Array.isArray(payload["runs"])
  ) {
    throw publishFailure("Cross-platform evidence does not match the exact final bundle");
  }
  const manifestHashes = publicationManifestHashes(claim.files);
  const identities: string[] = [];
  let sharedSourceDigest: string | undefined;
  for (const run of payload["runs"]) {
    if (!hasExactKeys(run, [
      "checks",
      "nodeVersion",
      "os",
      "releaseBundleDigestSha256",
      "sbomDigestSha256",
      "skillPackageDigestSha256",
      "sourceDigestSha256",
      "status",
    ])) {
      throw publishFailure("Cross-platform evidence run schema is invalid");
    }
    const checks = run["checks"];
    const sourceDigest = run["sourceDigestSha256"];
    if (
      typeof run["os"] !== "string" ||
      typeof run["nodeVersion"] !== "string" ||
      run["status"] !== "pass" ||
      typeof sourceDigest !== "string" ||
      !fingerprintPattern.test(sourceDigest) ||
      run["releaseBundleDigestSha256"] !== verified.manifestSha256 ||
      run["sbomDigestSha256"] !== manifestHashes.sbom ||
      run["skillPackageDigestSha256"] !== manifestHashes.skill ||
      !Array.isArray(checks) ||
      [...checks].sort().join("\n") !== [...requiredMatrixChecks].sort().join("\n")
    ) {
      throw publishFailure("Cross-platform evidence run is incomplete or not bound to the release");
    }
    sharedSourceDigest ??= sourceDigest;
    if (sourceDigest !== sharedSourceDigest) {
      throw publishFailure("Cross-platform evidence source digests are not reproducible");
    }
    identities.push(`${run["os"]}/${run["nodeVersion"]}`);
  }
  if (identities.sort().join("\n") !== [...requiredMatrix].sort().join("\n")) {
    throw publishFailure("Cross-platform evidence must contain the exact required OS and Node matrix");
  }
  return { runs: payload["runs"] };
}

function publicationManifestHashes(files: unknown): { sbom: string; skill: string } {
  if (!Array.isArray(files)) {
    throw publishFailure("Release manifest files are unavailable for publication evidence binding");
  }
  const findHash = (path: string): string | undefined => {
    const entry = files.find((value) => isRecord(value) && value["path"] === path);
    return isRecord(entry) && typeof entry["sha256"] === "string" ? entry["sha256"] : undefined;
  };
  const sbom = findHash("sbom.cdx.json");
  const skill = findHash("skills/sweep-dust/runtime/runtime-manifest.json");
  if (!sbom || !skill || !fingerprintPattern.test(sbom) || !fingerprintPattern.test(skill)) {
    throw publishFailure("Release manifest lacks exact SBOM or Skill package evidence hashes");
  }
  return { sbom, skill };
}

function attestationMatchesBundle(
  payload: Record<string, unknown>,
  verified: { manifestSha256: string; manifestByteLength: number; bundleFileCount: number },
): boolean {
  return payload["manifestSha256"] === verified.manifestSha256 &&
    payload["manifestByteLength"] === verified.manifestByteLength &&
    payload["bundleFileCount"] === verified.bundleFileCount;
}

function hasExactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return isRecord(value) && Object.keys(value).sort().join("\n") === [...keys].sort().join("\n");
}

function decodeCanonicalBase64(value: string, maxBytes: number): Buffer {
  if (value.length === 0 || value.length > Math.ceil(maxBytes / 3) * 4 + 4 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(value)) {
    throw new Error("base64");
  }
  const bytes = Buffer.from(value, "base64");
  if (bytes.byteLength > maxBytes || bytes.toString("base64") !== value) {
    throw new Error("base64");
  }
  return bytes;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function publishFailure(message: string): SweepDustError {
  return new SweepDustError(message, "INVARIANT_FAILED", { check: "publishCheck" });
}
