import { createHash, createPublicKey, verify } from "node:crypto";
import {
  lstatSync,
  readdirSync,
  realpathSync,
  type BigIntStats,
} from "node:fs";
import { isAbsolute, join, posix, relative, resolve, sep, win32 } from "node:path";
import { TextDecoder } from "node:util";

import { readBoundedRegularFile } from "../storage/boundedFile.js";

export const agentWalletExecutionBundleSignatureDomain =
  "sweep-dust/agent-wallet-execution-bundle-manifest/v1";

const signatureDomainBytes = Buffer.from(`${agentWalletExecutionBundleSignatureDomain}\0`, "utf8");
const maxManifestBytes = 4 * 1024 * 1024;
const maxBundleFileBytes = 64 * 1024 * 1024;
const maxBundleTotalBytes = 512 * 1024 * 1024;
const maxBundleFileCount = 16_384;
const maxBundleDepth = 64;
const maxBundlePathLength = 512;
const manifestKeys = [
  "architecture",
  "entryPoint",
  "files",
  "keyId",
  "nodeRuntime",
  "packageName",
  "packageVersion",
  "platform",
  "sequence",
  "schemaVersion",
  "validFromUnixSeconds",
  "validUntilUnixSeconds",
] as const;
const manifestFileKeys = ["byteLength", "path", "sha256"] as const;

export interface AgentWalletExecutionBundleManifestFile {
  path: string;
  byteLength: number;
  sha256: string;
}

export interface AgentWalletExecutionBundleManifest {
  schemaVersion: 2;
  packageName: string;
  packageVersion: string;
  platform: string;
  architecture: string;
  nodeRuntime: string;
  keyId: string;
  validFromUnixSeconds: number;
  validUntilUnixSeconds: number;
  sequence: number;
  entryPoint: string;
  files: AgentWalletExecutionBundleManifestFile[];
}

export interface AgentWalletExecutionBundleTrustPolicy {
  publicKeyPem: string;
  publicKeyFingerprintSha256: string;
  expectedPackageName: string;
  expectedPackageVersion: string;
  expectedPlatform: string;
  expectedArchitecture: string;
  expectedNodeRuntime: string;
  trustedKeyId: string;
  revokedKeyIds: readonly string[];
  nowUnixSeconds: number;
  minimumSequence: number;
  expectedEntryPoint: string;
}

export interface VerifyAgentWalletExecutionBundleInput {
  bundleRoot: string;
  manifestBytes: string | Uint8Array;
  signatureBase64: string;
  trustPolicy: AgentWalletExecutionBundleTrustPolicy;
}

export interface AgentWalletExecutionBundleVerificationResult {
  verified: true;
  packageName: string;
  packageVersion: string;
  platform: string;
  architecture: string;
  nodeRuntime: string;
  keyId: string;
  validFromUnixSeconds: number;
  validUntilUnixSeconds: number;
  sequence: number;
  entryPoint: string;
  fileCount: number;
  totalByteLength: number;
  manifestSha256: string;
  publicKeyFingerprintSha256: string;
}

export class AgentWalletExecutionBundleVerificationError extends Error {
  readonly name = "AgentWalletExecutionBundleVerificationError";

  constructor(
    message: string,
    readonly reasonCode: string,
  ) {
    super(message);
  }
}

export function canonicalAgentWalletExecutionBundleManifestBytes(
  manifest: AgentWalletExecutionBundleManifest,
): Buffer {
  const validated = validateManifest(manifest);
  return Buffer.from(JSON.stringify({
    schemaVersion: validated.schemaVersion,
    packageName: validated.packageName,
    packageVersion: validated.packageVersion,
    platform: validated.platform,
    architecture: validated.architecture,
    nodeRuntime: validated.nodeRuntime,
    keyId: validated.keyId,
    validFromUnixSeconds: validated.validFromUnixSeconds,
    validUntilUnixSeconds: validated.validUntilUnixSeconds,
    sequence: validated.sequence,
    entryPoint: validated.entryPoint,
    files: validated.files.map((file) => ({
      path: file.path,
      byteLength: file.byteLength,
      sha256: file.sha256,
    })),
  }), "utf8");
}

export function agentWalletExecutionBundleSignaturePayload(
  canonicalManifestBytes: string | Uint8Array,
): Buffer {
  const bytes = boundedManifestBytes(canonicalManifestBytes);
  return Buffer.concat([signatureDomainBytes, bytes]);
}

export function agentWalletExecutionBundlePublicKeyFingerprint(
  publicKeyPem: string,
): string {
  const publicKey = parseEd25519PublicKey(publicKeyPem);
  return createHash("sha256")
    .update(publicKey.export({ type: "spki", format: "der" }))
    .digest("hex");
}

export function verifyAgentWalletExecutionBundle(
  input: VerifyAgentWalletExecutionBundleInput,
): AgentWalletExecutionBundleVerificationResult {
  const manifestBytes = boundedManifestBytes(input.manifestBytes);
  const manifest = parseManifest(manifestBytes);
  const canonicalBytes = canonicalAgentWalletExecutionBundleManifestBytes(manifest);
  if (!manifestBytes.equals(canonicalBytes)) {
    fail("Agent Wallet execution bundle manifest is not canonical", "manifest_not_canonical");
  }

  validateTrustPolicy(input.trustPolicy);
  const publicKey = parseEd25519PublicKey(input.trustPolicy.publicKeyPem);
  const publicKeyFingerprintSha256 = createHash("sha256")
    .update(publicKey.export({ type: "spki", format: "der" }))
    .digest("hex");
  if (publicKeyFingerprintSha256 !== input.trustPolicy.publicKeyFingerprintSha256) {
    fail("Agent Wallet execution bundle public key fingerprint is not trusted", "public_key_untrusted");
  }
  const signature = decodeCanonicalEd25519Signature(input.signatureBase64);
  if (!verify(null, agentWalletExecutionBundleSignaturePayload(canonicalBytes), publicKey, signature)) {
    fail("Agent Wallet execution bundle signature verification failed", "signature_invalid");
  }

  assertManifestMatchesTrustPolicy(manifest, input.trustPolicy);
  const actualFiles = inspectExactBundleTree(input.bundleRoot);
  assertExactFileSet(manifest.files, actualFiles);

  const totalByteLength = actualFiles.reduce((total, file) => total + file.byteLength, 0);
  return {
    verified: true,
    packageName: manifest.packageName,
    packageVersion: manifest.packageVersion,
    platform: manifest.platform,
    architecture: manifest.architecture,
    nodeRuntime: manifest.nodeRuntime,
    keyId: manifest.keyId,
    validFromUnixSeconds: manifest.validFromUnixSeconds,
    validUntilUnixSeconds: manifest.validUntilUnixSeconds,
    sequence: manifest.sequence,
    entryPoint: manifest.entryPoint,
    fileCount: actualFiles.length,
    totalByteLength,
    manifestSha256: createHash("sha256").update(canonicalBytes).digest("hex"),
    publicKeyFingerprintSha256,
  };
}

function boundedManifestBytes(value: string | Uint8Array): Buffer {
  const bytes = typeof value === "string" ? Buffer.from(value, "utf8") : Buffer.from(value);
  if (bytes.byteLength < 1 || bytes.byteLength > maxManifestBytes) {
    fail("Agent Wallet execution bundle manifest exceeds the bounded size", "manifest_size_invalid");
  }
  return bytes;
}

function parseManifest(bytes: Buffer): AgentWalletExecutionBundleManifest {
  let parsed: unknown;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    parsed = JSON.parse(text) as unknown;
  } catch {
    fail("Agent Wallet execution bundle manifest is malformed", "manifest_malformed");
  }
  return validateManifest(parsed);
}

function validateManifest(value: unknown): AgentWalletExecutionBundleManifest {
  if (!isPlainRecord(value) || !hasExactKeys(value, manifestKeys)) {
    fail("Agent Wallet execution bundle manifest schema is invalid", "manifest_schema_invalid");
  }
  if (value["schemaVersion"] !== 2) {
    fail("Agent Wallet execution bundle manifest version is unsupported", "manifest_version_unsupported");
  }
  const packageName = boundedText(value["packageName"], 128, "package name");
  const packageVersion = boundedText(value["packageVersion"], 128, "package version");
  const platform = boundedText(value["platform"], 64, "platform");
  const architecture = boundedText(value["architecture"], 64, "architecture");
  const nodeRuntime = boundedText(value["nodeRuntime"], 64, "Node runtime");
  const keyId = boundedIdentifier(value["keyId"], "key id");
  const validFromUnixSeconds = positiveSafeInteger(value["validFromUnixSeconds"], "valid from");
  const validUntilUnixSeconds = positiveSafeInteger(value["validUntilUnixSeconds"], "valid until");
  const sequence = positiveSafeInteger(value["sequence"], "sequence");
  if (validUntilUnixSeconds <= validFromUnixSeconds || validUntilUnixSeconds - validFromUnixSeconds > 366 * 86_400) {
    fail("Agent Wallet execution bundle validity window is invalid", "manifest_validity_invalid");
  }
  const entryPoint = safeManifestPath(value["entryPoint"]);
  if (!Array.isArray(value["files"]) || value["files"].length < 1 || value["files"].length > maxBundleFileCount) {
    fail("Agent Wallet execution bundle manifest file count is invalid", "manifest_file_count_invalid");
  }

  const files: AgentWalletExecutionBundleManifestFile[] = [];
  const exactPaths = new Set<string>();
  const windowsPaths = new Map<string, string>();
  let previousPath: string | undefined;
  let totalByteLength = 0;
  for (const rawFile of value["files"]) {
    if (!isPlainRecord(rawFile) || !hasExactKeys(rawFile, manifestFileKeys)) {
      fail("Agent Wallet execution bundle manifest file schema is invalid", "manifest_file_schema_invalid");
    }
    const path = safeManifestPath(rawFile["path"]);
    if (exactPaths.has(path)) {
      fail("Agent Wallet execution bundle manifest contains duplicate paths", "manifest_path_duplicate");
    }
    const windowsPath = path.toLowerCase();
    const existingWindowsPath = windowsPaths.get(windowsPath);
    if (existingWindowsPath !== undefined && existingWindowsPath !== path) {
      fail("Agent Wallet execution bundle manifest contains a Windows path collision", "manifest_windows_path_collision");
    }
    if (previousPath !== undefined && previousPath >= path) {
      fail("Agent Wallet execution bundle manifest files are not strictly sorted", "manifest_files_unsorted");
    }
    const byteLength = boundedFileByteLength(rawFile["byteLength"]);
    const sha256 = rawFile["sha256"];
    if (typeof sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(sha256)) {
      fail("Agent Wallet execution bundle manifest file hash is invalid", "manifest_file_hash_invalid");
    }
    totalByteLength += byteLength;
    if (!Number.isSafeInteger(totalByteLength) || totalByteLength > maxBundleTotalBytes) {
      fail("Agent Wallet execution bundle exceeds the bounded total size", "bundle_total_size_exceeded");
    }
    exactPaths.add(path);
    windowsPaths.set(windowsPath, path);
    previousPath = path;
    files.push({ path, byteLength, sha256 });
  }
  if (!exactPaths.has(entryPoint)) {
    fail("Agent Wallet execution bundle entrypoint is not in the signed file set", "manifest_entrypoint_missing");
  }

  return {
    schemaVersion: 2,
    packageName,
    packageVersion,
    platform,
    architecture,
    nodeRuntime,
    keyId,
    validFromUnixSeconds,
    validUntilUnixSeconds,
    sequence,
    entryPoint,
    files,
  };
}

function validateTrustPolicy(policy: AgentWalletExecutionBundleTrustPolicy): void {
  boundedText(policy.expectedPackageName, 128, "trusted package name");
  boundedText(policy.expectedPackageVersion, 128, "trusted package version");
  boundedText(policy.expectedPlatform, 64, "trusted platform");
  boundedText(policy.expectedArchitecture, 64, "trusted architecture");
  boundedText(policy.expectedNodeRuntime, 64, "trusted Node runtime");
  boundedIdentifier(policy.trustedKeyId, "trusted key id");
  positiveSafeInteger(policy.nowUnixSeconds, "trusted current time");
  positiveSafeInteger(policy.minimumSequence, "minimum sequence");
  if (
    !Array.isArray(policy.revokedKeyIds) ||
    policy.revokedKeyIds.length > 64 ||
    new Set(policy.revokedKeyIds).size !== policy.revokedKeyIds.length
  ) {
    fail("Agent Wallet execution bundle revoked key policy is invalid", "trust_policy_invalid");
  }
  for (const keyId of policy.revokedKeyIds) {
    boundedIdentifier(keyId, "revoked key id");
  }
  safeManifestPath(policy.expectedEntryPoint);
  if (!/^[a-f0-9]{64}$/u.test(policy.publicKeyFingerprintSha256)) {
    fail("Agent Wallet execution bundle trusted key fingerprint is invalid", "trust_policy_invalid");
  }
}

function assertManifestMatchesTrustPolicy(
  manifest: AgentWalletExecutionBundleManifest,
  policy: AgentWalletExecutionBundleTrustPolicy,
): void {
  if (manifest.packageName !== policy.expectedPackageName) {
    fail("Agent Wallet execution bundle package name does not match trust policy", "package_name_mismatch");
  }
  if (manifest.packageVersion !== policy.expectedPackageVersion) {
    fail("Agent Wallet execution bundle package version does not match trust policy", "package_version_mismatch");
  }
  if (manifest.platform !== policy.expectedPlatform) {
    fail("Agent Wallet execution bundle platform does not match trust policy", "platform_mismatch");
  }
  if (manifest.architecture !== policy.expectedArchitecture) {
    fail("Agent Wallet execution bundle architecture does not match trust policy", "architecture_mismatch");
  }
  if (manifest.nodeRuntime !== policy.expectedNodeRuntime) {
    fail("Agent Wallet execution bundle Node runtime does not match trust policy", "node_runtime_mismatch");
  }
  if (manifest.keyId !== policy.trustedKeyId) {
    fail("Agent Wallet execution bundle key id does not match trust policy", "key_id_mismatch");
  }
  if (policy.revokedKeyIds.includes(manifest.keyId)) {
    fail("Agent Wallet execution bundle signing key is revoked", "key_revoked");
  }
  if (
    policy.nowUnixSeconds < manifest.validFromUnixSeconds ||
    policy.nowUnixSeconds >= manifest.validUntilUnixSeconds
  ) {
    fail("Agent Wallet execution bundle is outside its validity window", "manifest_expired");
  }
  if (manifest.sequence < policy.minimumSequence) {
    fail("Agent Wallet execution bundle rollback sequence is stale", "rollback_detected");
  }
  if (manifest.entryPoint !== policy.expectedEntryPoint) {
    fail("Agent Wallet execution bundle entrypoint does not match trust policy", "entrypoint_mismatch");
  }
}

function boundedIdentifier(value: unknown, label: string): string {
  const text = boundedText(value, 64, label);
  if (!/^[A-Za-z0-9._-]+$/u.test(text)) {
    fail(`Agent Wallet execution bundle ${label} is invalid`, "manifest_schema_invalid");
  }
  return text;
}

function positiveSafeInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || Number(value) <= 0) {
    fail(`Agent Wallet execution bundle ${label} is invalid`, "manifest_schema_invalid");
  }
  return Number(value);
}

function inspectExactBundleTree(bundleRoot: string): AgentWalletExecutionBundleManifestFile[] {
  const resolvedRoot = resolve(bundleRoot);
  const rootBefore = safeLstat(resolvedRoot, "bundle_root_invalid");
  if (rootBefore.isSymbolicLink()) {
    fail("Agent Wallet execution bundle root must not traverse a link or reparse point", "bundle_root_not_canonical");
  }
  if (!rootBefore.isDirectory()) {
    fail("Agent Wallet execution bundle root must be a regular directory", "bundle_root_invalid");
  }
  const canonicalRoot = safeRealpath(resolvedRoot, "bundle_root_invalid");
  if (!samePlatformPath(resolvedRoot, canonicalRoot)) {
    fail("Agent Wallet execution bundle root must not traverse a link or reparse point", "bundle_root_not_canonical");
  }

  const files: AgentWalletExecutionBundleManifestFile[] = [];
  const windowsPaths = new Map<string, string>();
  const state = { totalByteLength: 0 };
  inspectDirectory(canonicalRoot, canonicalRoot, files, windowsPaths, state, 0);
  if (files.length < 1) {
    fail("Agent Wallet execution bundle must contain at least one file", "bundle_empty");
  }
  return files.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
}

function inspectDirectory(
  root: string,
  directory: string,
  files: AgentWalletExecutionBundleManifestFile[],
  windowsPaths: Map<string, string>,
  state: { totalByteLength: number },
  depth: number,
): void {
  if (depth > maxBundleDepth) {
    fail("Agent Wallet execution bundle directory depth exceeds the bounded limit", "bundle_depth_exceeded");
  }
  const before = safeLstat(directory, "bundle_tree_unsafe");
  if (!before.isDirectory() || before.isSymbolicLink()) {
    fail("Agent Wallet execution bundle contains a symbolic link or reparse point", "bundle_tree_unsafe");
  }
  assertContainedRealPath(root, directory);

  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true })
      .sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
  } catch {
    fail("Agent Wallet execution bundle directory could not be read", "bundle_tree_unreadable");
  }
  for (const entry of entries) {
    const absolutePath = join(directory, entry.name);
    const stats = safeLstat(absolutePath, "bundle_tree_unsafe");
    if (entry.isSymbolicLink() || stats.isSymbolicLink()) {
      fail("Agent Wallet execution bundle contains a symbolic link or reparse point", "bundle_tree_unsafe");
    }
    if (entry.isDirectory() && stats.isDirectory()) {
      inspectDirectory(root, absolutePath, files, windowsPaths, state, depth + 1);
      continue;
    }
    if (!entry.isFile() || !stats.isFile()) {
      fail("Agent Wallet execution bundle contains a non-regular filesystem entry", "bundle_tree_unsafe");
    }
    inspectFile(root, absolutePath, stats, files, windowsPaths, state);
  }
  const after = safeLstat(directory, "bundle_tree_changed");
  if (!sameFileIdentity(before, after)) {
    fail("Agent Wallet execution bundle changed during verification", "bundle_tree_changed");
  }
}

function inspectFile(
  root: string,
  absolutePath: string,
  before: BigIntStats,
  files: AgentWalletExecutionBundleManifestFile[],
  windowsPaths: Map<string, string>,
  state: { totalByteLength: number },
): void {
  if (before.nlink > 1n) {
    fail("Agent Wallet execution bundle contains a hard-linked file", "bundle_hardlink_rejected");
  }
  if (before.size < 0n || before.size > BigInt(maxBundleFileBytes)) {
    fail("Agent Wallet execution bundle file exceeds the bounded size", "bundle_file_size_exceeded");
  }
  const canonicalPath = assertContainedRealPath(root, absolutePath);
  const path = safeManifestPath(relative(root, canonicalPath).split(sep).join("/"));
  const windowsPath = path.toLowerCase();
  const existingWindowsPath = windowsPaths.get(windowsPath);
  if (existingWindowsPath !== undefined && existingWindowsPath !== path) {
    fail("Agent Wallet execution bundle contains a Windows path collision", "bundle_windows_path_collision");
  }
  if (files.length >= maxBundleFileCount) {
    fail("Agent Wallet execution bundle file count exceeds the bounded limit", "bundle_file_count_exceeded");
  }

  let bytes: Buffer;
  try {
    bytes = readBoundedRegularFile(canonicalPath, {
      maxBytes: maxBundleFileBytes,
      description: "Agent Wallet execution bundle file",
    });
  } catch {
    fail("Agent Wallet execution bundle file could not be read", "bundle_file_unreadable");
  }
  if (bytes.byteLength > maxBundleFileBytes) {
    fail("Agent Wallet execution bundle file exceeds the bounded size", "bundle_file_size_exceeded");
  }
  const after = safeLstat(canonicalPath, "bundle_tree_changed");
  if (!sameFileIdentity(before, after) || BigInt(bytes.byteLength) !== after.size) {
    fail("Agent Wallet execution bundle changed during verification", "bundle_tree_changed");
  }
  state.totalByteLength += bytes.byteLength;
  if (!Number.isSafeInteger(state.totalByteLength) || state.totalByteLength > maxBundleTotalBytes) {
    fail("Agent Wallet execution bundle exceeds the bounded total size", "bundle_total_size_exceeded");
  }
  windowsPaths.set(windowsPath, path);
  files.push({
    path,
    byteLength: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  });
}

function assertExactFileSet(
  expected: AgentWalletExecutionBundleManifestFile[],
  actual: AgentWalletExecutionBundleManifestFile[],
): void {
  if (expected.length !== actual.length) {
    fail("Agent Wallet execution bundle file set does not match the signed manifest", "bundle_file_set_mismatch");
  }
  for (let index = 0; index < expected.length; index += 1) {
    const expectedFile = expected[index];
    const actualFile = actual[index];
    if (!expectedFile || !actualFile || expectedFile.path !== actualFile.path) {
      fail("Agent Wallet execution bundle file set does not match the signed manifest", "bundle_file_set_mismatch");
    }
    if (expectedFile.byteLength !== actualFile.byteLength) {
      fail("Agent Wallet execution bundle file length does not match the signed manifest", "bundle_file_length_mismatch");
    }
    if (expectedFile.sha256 !== actualFile.sha256) {
      fail("Agent Wallet execution bundle file hash does not match the signed manifest", "bundle_file_hash_mismatch");
    }
  }
}

function safeManifestPath(value: unknown): string {
  if (typeof value !== "string" || value.length < 1 || value.length > maxBundlePathLength) {
    fail("Agent Wallet execution bundle manifest path is invalid", "manifest_path_invalid");
  }
  if (
    value !== value.normalize("NFC") ||
    value.includes("\\") ||
    value.includes("\0") ||
    isAbsolute(value) ||
    posix.isAbsolute(value) ||
    win32.isAbsolute(value) ||
    /^[A-Za-z]:/u.test(value)
  ) {
    fail("Agent Wallet execution bundle manifest path is unsafe", "manifest_path_unsafe");
  }
  const segments = value.split("/");
  if (
    segments.some((segment) =>
      segment.length < 1 || segment === "." || segment === ".." || /[\u0000-\u001f\u007f]/u.test(segment))
  ) {
    fail("Agent Wallet execution bundle manifest path is unsafe", "manifest_path_unsafe");
  }
  return value;
}

function boundedText(value: unknown, maximumLength: number, label: string): string {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > maximumLength ||
    value !== value.trim() ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    fail(`Agent Wallet execution bundle ${label} is invalid`, "manifest_schema_invalid");
  }
  return value;
}

function boundedFileByteLength(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) > maxBundleFileBytes) {
    fail("Agent Wallet execution bundle manifest file length is invalid", "manifest_file_length_invalid");
  }
  return value as number;
}

function parseEd25519PublicKey(publicKeyPem: string) {
  try {
    const key = createPublicKey(publicKeyPem);
    if (key.asymmetricKeyType !== "ed25519") {
      throw new Error("wrong key type");
    }
    return key;
  } catch {
    fail("Agent Wallet execution bundle requires an Ed25519 public key", "public_key_invalid");
  }
}

function decodeCanonicalEd25519Signature(encoded: string): Buffer {
  if (!/^[A-Za-z0-9+/]{86}==$/u.test(encoded)) {
    fail("Agent Wallet execution bundle signature encoding is invalid", "signature_malformed");
  }
  const decoded = Buffer.from(encoded, "base64");
  if (decoded.byteLength !== 64 || decoded.toString("base64") !== encoded) {
    fail("Agent Wallet execution bundle signature encoding is invalid", "signature_malformed");
  }
  return decoded;
}

function safeLstat(path: string, reasonCode: string): BigIntStats {
  try {
    return lstatSync(path, { bigint: true });
  } catch {
    fail("Agent Wallet execution bundle filesystem state is unavailable", reasonCode);
  }
}

function safeRealpath(path: string, reasonCode: string): string {
  try {
    return realpathSync(path);
  } catch {
    fail("Agent Wallet execution bundle path could not be resolved", reasonCode);
  }
}

function assertContainedRealPath(root: string, path: string): string {
  const canonicalPath = safeRealpath(path, "bundle_path_escape");
  const relativePath = relative(root, canonicalPath);
  if (relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
    fail("Agent Wallet execution bundle path resolves outside the bundle root", "bundle_path_escape");
  }
  return canonicalPath;
}

function sameFileIdentity(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev &&
    left.ino === right.ino &&
    left.mode === right.mode &&
    left.nlink === right.nlink &&
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs;
}

function samePlatformPath(left: string, right: string): boolean {
  const normalizedLeft = resolve(left);
  const normalizedRight = resolve(right);
  return process.platform === "win32"
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight;
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  return keys.length === sortedExpected.length && keys.every((key, index) => key === sortedExpected[index]);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function fail(message: string, reasonCode: string): never {
  throw new AgentWalletExecutionBundleVerificationError(message, reasonCode);
}
