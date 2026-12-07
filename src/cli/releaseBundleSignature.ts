import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
  verify,
  type KeyObject,
} from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { SweepDustError } from "../domain/errors.js";
import { readBoundedRegularFile } from "../storage/boundedFile.js";
import { verifyReleaseBundle } from "./releaseBundleVerifier.js";
import { releaseSbomFileName } from "./releaseSbom.js";
import { verifySkillPackage } from "./skillPackage.js";

const SIGNED_FILE = "release-manifest.json";
const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
const MAX_SIGNATURE_ARTIFACT_BYTES = 16 * 1024;
const EXPECTED_ARTIFACT_KEYS = [
  "alg",
  "manifestByteLength",
  "manifestSha256",
  "schemaVersion",
  "signature",
  "signedFile",
] as const;

export interface ReleaseBundleSignatureArtifact {
  schemaVersion: 1;
  alg: "ed25519";
  signedFile: typeof SIGNED_FILE;
  manifestSha256: string;
  manifestByteLength: number;
  signature: string;
}

export interface SignReleaseBundleInput {
  bundleDir: string;
  privateKeyPem: string;
  signaturePath?: string;
  reviewedRootDir?: string;
}

export interface VerifyReleaseBundleSignatureInput {
  bundleDir: string;
  publicKeyPem: string;
  signaturePath?: string;
  reviewedRootDir?: string;
}

export interface ReleaseBundleSignatureResult {
  ok: true;
  alg: "ed25519";
  manifestSha256: string;
  manifestByteLength: number;
  bundleFileCount: number;
  publicKeyFingerprint: string;
}

export interface SignReleaseBundleResult extends ReleaseBundleSignatureResult {
  created: boolean;
}

interface ReleaseBundleSignatureCliInput {
  argv?: string[];
  env?: NodeJS.ProcessEnv;
}

export function signReleaseBundle(input: SignReleaseBundleInput): SignReleaseBundleResult {
  const bundle = assertValidBundle(input.bundleDir, input.reviewedRootDir);
  const manifestBytes = bundle.manifestBytes;
  const privateKey = parseEd25519PrivateKey(input.privateKeyPem);
  const publicKey = createPublicKey(privateKey);
  const signaturePath = resolveSignaturePath(bundle.bundleDir, input.signaturePath);
  assertDetachedOutputPath(bundle.bundleDir, signaturePath);

  const artifact: ReleaseBundleSignatureArtifact = {
    schemaVersion: 1,
    alg: "ed25519",
    signedFile: SIGNED_FILE,
    manifestSha256: sha256(manifestBytes),
    manifestByteLength: manifestBytes.byteLength,
    signature: sign(null, manifestBytes, privateKey).toString("base64"),
  };
  const serialized = `${JSON.stringify(artifact, null, 2)}\n`;
  const created = writeDetachedArtifact(signaturePath, serialized);

  return {
    ok: true,
    created,
    alg: "ed25519",
    manifestSha256: artifact.manifestSha256,
    manifestByteLength: artifact.manifestByteLength,
    bundleFileCount: bundle.fileCount,
    publicKeyFingerprint: fingerprint(publicKey),
  };
}

export function verifyReleaseBundleSignature(
  input: VerifyReleaseBundleSignatureInput,
): ReleaseBundleSignatureResult {
  const bundle = assertValidBundle(input.bundleDir, input.reviewedRootDir);
  const manifestBytes = bundle.manifestBytes;
  const signaturePath = resolveSignaturePath(bundle.bundleDir, input.signaturePath);
  assertDetachedOutputPath(bundle.bundleDir, signaturePath);
  const artifact = parseSignatureArtifact(
    readBoundedFile(signaturePath, MAX_SIGNATURE_ARTIFACT_BYTES, "release signature artifact").toString("utf8"),
  );

  if (
    artifact.manifestSha256 !== sha256(manifestBytes) ||
    artifact.manifestByteLength !== manifestBytes.byteLength
  ) {
    throw invariantFailure("Release bundle signature metadata does not match the manifest");
  }

  const publicKey = parseEd25519PublicKey(input.publicKeyPem);
  const signatureBytes = decodeCanonicalSignature(artifact.signature);
  if (!verify(null, manifestBytes, publicKey, signatureBytes)) {
    throw invariantFailure("Release bundle signature verification failed");
  }

  return {
    ok: true,
    alg: "ed25519",
    manifestSha256: artifact.manifestSha256,
    manifestByteLength: artifact.manifestByteLength,
    bundleFileCount: bundle.fileCount,
    publicKeyFingerprint: fingerprint(publicKey),
  };
}

export function runReleaseBundleSignerCli(input: ReleaseBundleSignatureCliInput = {}): string {
  const argv = input.argv ?? process.argv.slice(2);
  const env = input.env ?? process.env;
  const parsedArgs = parseSignatureCliArgs(argv, ["--bundle", "--private-key", "--signature", "--root"]);
  const bundleDir = parsedArgs.get("--bundle");
  if (!bundleDir) {
    throw invariantFailure("Release bundle signing requires --bundle <path>");
  }
  const privateKeyPath = parsedArgs.get("--private-key") ?? env["SWEEP_DUST_RELEASE_BUNDLE_PRIVATE_KEY_PATH"];
  if (!privateKeyPath) {
    throw invariantFailure(
      "Release bundle signing requires --private-key or SWEEP_DUST_RELEASE_BUNDLE_PRIVATE_KEY_PATH",
    );
  }
  assertKeyPathOutsideBundle(bundleDir, privateKeyPath, "private key");

  const signaturePath = parsedArgs.get("--signature") ?? env["SWEEP_DUST_RELEASE_BUNDLE_SIGNATURE_PATH"];
  const reviewedRootDir = parsedArgs.get("--root");
  return `${JSON.stringify(signReleaseBundle({
    bundleDir,
    privateKeyPem: readKeyFile(privateKeyPath, "private key"),
    ...(signaturePath ? { signaturePath } : {}),
    ...(reviewedRootDir ? { reviewedRootDir } : {}),
  }), null, 2)}\n`;
}

export function runReleaseBundleSignatureVerifierCli(input: ReleaseBundleSignatureCliInput = {}): string {
  const argv = input.argv ?? process.argv.slice(2);
  const env = input.env ?? process.env;
  const parsedArgs = parseSignatureCliArgs(argv, ["--bundle", "--public-key", "--signature", "--root"]);
  const bundleDir = parsedArgs.get("--bundle");
  if (!bundleDir) {
    throw invariantFailure("Release bundle signature verification requires --bundle <path>");
  }
  const publicKeyPath = parsedArgs.get("--public-key") ?? env["SWEEP_DUST_RELEASE_BUNDLE_PUBLIC_KEY_PATH"];
  if (!publicKeyPath) {
    throw invariantFailure(
      "Release bundle signature verification requires --public-key or SWEEP_DUST_RELEASE_BUNDLE_PUBLIC_KEY_PATH",
    );
  }

  const signaturePath = parsedArgs.get("--signature") ?? env["SWEEP_DUST_RELEASE_BUNDLE_SIGNATURE_PATH"];
  const reviewedRootDir = parsedArgs.get("--root");
  return `${JSON.stringify(verifyReleaseBundleSignature({
    bundleDir,
    publicKeyPem: readKeyFile(publicKeyPath, "public key"),
    ...(signaturePath ? { signaturePath } : {}),
    ...(reviewedRootDir ? { reviewedRootDir } : {}),
  }), null, 2)}\n`;
}

function assertValidBundle(
  bundleDir: string,
  reviewedRootDir?: string,
): { bundleDir: string; fileCount: number; manifestBytes: Buffer } {
  const resolvedBundleDir = resolve(bundleDir);
  const manifestPath = join(resolvedBundleDir, SIGNED_FILE);
  const manifestBeforeVerification = readBoundedFile(manifestPath, MAX_MANIFEST_BYTES, "release manifest");
  const standaloneSkillPackage = isStandaloneSkillPackage(resolvedBundleDir, manifestBeforeVerification);
  let report;
  try {
    report = standaloneSkillPackage
      ? verifySkillPackage({
        packageDir: resolvedBundleDir,
        ...(reviewedRootDir ? { reviewedRootDir } : {}),
      })
      : verifyReleaseBundle({
        bundleDir: resolvedBundleDir,
        ...(reviewedRootDir ? { reviewedRootDir } : {}),
      });
  } catch {
    throw invariantFailure("Release bundle integrity verification could not be completed");
  }
  if (!report.ok) {
    throw invariantFailure("Release bundle integrity verification failed before signature processing");
  }
  const manifestAfterVerification = readBoundedFile(manifestPath, MAX_MANIFEST_BYTES, "release manifest");
  if (!manifestBeforeVerification.equals(manifestAfterVerification)) {
    throw invariantFailure("Release manifest changed during integrity verification");
  }
  return {
    bundleDir: resolvedBundleDir,
    fileCount: report.fileCount,
    manifestBytes: manifestAfterVerification,
  };
}

function isStandaloneSkillPackage(bundleDir: string, manifestBytes: Buffer): boolean {
  if (existsSync(join(bundleDir, releaseSbomFileName))) {
    return false;
  }
  try {
    const parsed = JSON.parse(manifestBytes.toString("utf8")) as unknown;
    return isPlainRecord(parsed) && parsed["packageName"] === "sweep-dust";
  } catch {
    return false;
  }
}

function resolveSignaturePath(bundleDir: string, signaturePath?: string): string {
  return resolve(signaturePath ?? `${resolve(bundleDir)}.sig.json`);
}

function assertDetachedOutputPath(bundleDir: string, signaturePath: string): void {
  const resolvedBundleDir = resolve(bundleDir);
  const resolvedOutputPath = resolve(signaturePath);
  if (isPathInside(resolvedBundleDir, resolvedOutputPath)) {
    throw invariantFailure("Detached release signature must be stored outside the release bundle");
  }
  const realBundleDir = safeRealpath(bundleDir, "release bundle");
  const parentPath = dirname(signaturePath);
  if (!existsSync(parentPath)) {
    try {
      mkdirSync(parentPath, { recursive: true });
    } catch {
      throw invariantFailure("Unable to prepare detached release signature output directory");
    }
  }
  const realParentPath = safeRealpath(parentPath, "signature output directory");
  const realOutputPath = join(realParentPath, basename(signaturePath));
  if (isPathInside(realBundleDir, realOutputPath)) {
    throw invariantFailure("Detached release signature must be stored outside the release bundle");
  }
  if (existsSync(signaturePath)) {
    try {
      if (lstatSync(signaturePath).isSymbolicLink()) {
        throw new Error("symbolic link");
      }
    } catch {
      throw invariantFailure("Detached release signature path must not be a symbolic link");
    }
  }
}

function assertKeyPathOutsideBundle(bundleDir: string, keyPath: string, label: string): void {
  const resolvedBundle = resolve(bundleDir);
  const resolvedKey = resolve(keyPath);
  if (isPathInside(resolvedBundle, resolvedKey)) {
    throw invariantFailure(`Release bundle ${label} must be stored outside the bundle`);
  }
  if (existsSync(bundleDir) && existsSync(keyPath)) {
    const realBundle = safeRealpath(bundleDir, "release bundle");
    const realKey = safeRealpath(keyPath, label);
    if (isPathInside(realBundle, realKey)) {
      throw invariantFailure(`Release bundle ${label} must be stored outside the bundle`);
    }
  }
}

function isPathInside(rootPath: string, candidatePath: string): boolean {
  const pathFromRoot = relative(rootPath, candidatePath);
  return pathFromRoot === "" || (
    pathFromRoot !== ".." &&
    !pathFromRoot.startsWith(`..${sep}`) &&
    !isAbsolute(pathFromRoot)
  );
}

function readBoundedFile(path: string, maxBytes: number, label: string): Buffer {
  try {
    return readBoundedRegularFile(path, {
      maxBytes,
      description: label,
    });
  } catch {
    throw invariantFailure(`Unable to read bounded ${label}`);
  }
}

function readKeyFile(path: string, label: string): string {
  return readBoundedFile(path, 64 * 1024, label).toString("utf8");
}

function parseEd25519PrivateKey(privateKeyPem: string): KeyObject {
  try {
    const key = createPrivateKey(privateKeyPem);
    if (key.asymmetricKeyType !== "ed25519") {
      throw new Error("wrong key type");
    }
    return key;
  } catch {
    throw invariantFailure("Release bundle signing requires an Ed25519 private key");
  }
}

function parseEd25519PublicKey(publicKeyPem: string): KeyObject {
  try {
    const key = createPublicKey(publicKeyPem);
    if (key.asymmetricKeyType !== "ed25519") {
      throw new Error("wrong key type");
    }
    return key;
  } catch {
    throw invariantFailure("Release bundle verification requires an Ed25519 public key");
  }
}

function parseSignatureArtifact(raw: string): ReleaseBundleSignatureArtifact {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw invariantFailure("Release bundle signature artifact is malformed");
  }
  if (!isPlainRecord(parsed)) {
    throw invariantFailure("Release bundle signature artifact is invalid");
  }
  const keys = Object.keys(parsed).sort();
  if (
    keys.length !== EXPECTED_ARTIFACT_KEYS.length ||
    keys.some((key, index) => key !== [...EXPECTED_ARTIFACT_KEYS].sort()[index]) ||
    parsed["schemaVersion"] !== 1 ||
    parsed["alg"] !== "ed25519" ||
    parsed["signedFile"] !== SIGNED_FILE ||
    typeof parsed["manifestSha256"] !== "string" ||
    !/^[a-f0-9]{64}$/.test(parsed["manifestSha256"]) ||
    typeof parsed["manifestByteLength"] !== "number" ||
    !Number.isSafeInteger(parsed["manifestByteLength"]) ||
    parsed["manifestByteLength"] < 1 ||
    parsed["manifestByteLength"] > MAX_MANIFEST_BYTES ||
    typeof parsed["signature"] !== "string"
  ) {
    throw invariantFailure("Release bundle signature artifact is invalid");
  }
  decodeCanonicalSignature(parsed["signature"]);
  return parsed as unknown as ReleaseBundleSignatureArtifact;
}

function decodeCanonicalSignature(encoded: string): Buffer {
  if (!/^[A-Za-z0-9+/]{86}==$/.test(encoded)) {
    throw invariantFailure("Release bundle signature encoding is invalid");
  }
  const decoded = Buffer.from(encoded, "base64");
  if (decoded.byteLength !== 64 || decoded.toString("base64") !== encoded) {
    throw invariantFailure("Release bundle signature encoding is invalid");
  }
  return decoded;
}

function writeDetachedArtifact(path: string, serialized: string): boolean {
  if (existsSync(path)) {
    const existing = readBoundedFile(path, MAX_SIGNATURE_ARTIFACT_BYTES, "release signature artifact").toString("utf8");
    if (existing === serialized) {
      return false;
    }
    throw invariantFailure("Detached release signature already exists with different content");
  }
  try {
    writeFileSync(path, serialized, { encoding: "utf8", flag: "wx", mode: 0o600 });
    return true;
  } catch {
    throw invariantFailure("Unable to create detached release signature");
  }
}

function parseSignatureCliArgs(argv: string[], allowedFlags: readonly string[]): Map<string, string> {
  const allowed = new Set(allowedFlags);
  const values = new Map<string, string>();
  if (argv.length % 2 !== 0) {
    throw invariantFailure("Release signature CLI requires --flag <value> arguments");
  }
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (!flag || !allowed.has(flag) || !value || value.startsWith("--") || values.has(flag)) {
      throw invariantFailure(`Release signature CLI accepts only unique ${allowedFlags.join(", ")} arguments`);
    }
    values.set(flag, value);
  }
  return values;
}

function fingerprint(publicKey: KeyObject): string {
  return createHash("sha256")
    .update(publicKey.export({ type: "spki", format: "der" }))
    .digest("hex");
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function safeRealpath(path: string, label: string): string {
  try {
    return realpathSync(path);
  } catch {
    throw invariantFailure(`Unable to resolve ${label}`);
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invariantFailure(message: string): SweepDustError {
  return new SweepDustError(message, "INVARIANT_FAILED", { check: "releaseBundleSignature" });
}
