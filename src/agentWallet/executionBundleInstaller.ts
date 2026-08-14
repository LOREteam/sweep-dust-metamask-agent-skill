import {
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { createHash } from "node:crypto";

import { hardenPrivateLocalPath } from "../storage/privateLocalPath.js";
import { readBoundedRegularFile } from "../storage/boundedFile.js";
import {
  verifyAgentWalletExecutionBundle,
  type AgentWalletExecutionBundleManifest,
  type AgentWalletExecutionBundleTrustPolicy,
} from "./executionBundleVerifier.js";
import type { InstalledAgentWalletExecutionAuthorityConfig } from "./executionAuthority.js";

const maxManifestBytes = 4 * 1024 * 1024;
const maxSignatureBytes = 4 * 1024;

export interface InstallAgentWalletExecutionBundleInput {
  sourceBundleRoot: string;
  sourceManifestPath: string;
  sourceSignaturePath: string;
  targetAuthorityRoot: string;
  trustPolicy: AgentWalletExecutionBundleTrustPolicy;
}

/**
 * Stages and activates a reviewed bundle without enrolling a trust root.
 * Production authority still depends exclusively on its compile-time policy.
 */
export function installAgentWalletExecutionBundle(
  input: InstallAgentWalletExecutionBundleInput,
): InstalledAgentWalletExecutionAuthorityConfig {
  const sourceBundleRoot = resolve(input.sourceBundleRoot);
  const targetAuthorityRoot = resolve(input.targetAuthorityRoot);
  if (!isAbsolute(input.targetAuthorityRoot) || existsSync(targetAuthorityRoot)) {
    throw new Error("Agent Wallet authority target must be a new absolute path");
  }
  const targetParent = dirname(targetAuthorityRoot);
  assertRegularDirectory(targetParent, "Agent Wallet authority target parent");
  if (containsPath(sourceBundleRoot, targetAuthorityRoot) || containsPath(targetAuthorityRoot, sourceBundleRoot)) {
    throw new Error("Agent Wallet authority source and target must be separate");
  }

  const manifestBytes = readBoundedRegular(input.sourceManifestPath, maxManifestBytes, "manifest");
  const signatureBytes = readBoundedRegular(input.sourceSignaturePath, maxSignatureBytes, "signature");
  const signatureBase64 = signatureBytes.toString("utf8").trim();
  const sourceVerification = verifyAgentWalletExecutionBundle({
    bundleRoot: sourceBundleRoot,
    manifestBytes,
    signatureBase64,
    trustPolicy: input.trustPolicy,
  });
  const manifest = JSON.parse(manifestBytes.toString("utf8")) as AgentWalletExecutionBundleManifest;
  const anchoredSequence = readSequenceAnchor(targetParent);
  if (manifest.sequence < anchoredSequence) {
    throw new Error("Agent Wallet execution bundle rollback sequence is below the durable anchor");
  }

  const stageRoot = mkdtempSync(join(targetParent, ".agent-wallet-authority-stage-"));
  let activated = false;
  try {
    const stagedBundleRoot = join(stageRoot, "bundle");
    mkdirSync(stagedBundleRoot, { mode: 0o700 });
    for (const file of manifest.files) {
      const sourcePath = containedPath(sourceBundleRoot, file.path);
      const stagedPath = containedPath(stagedBundleRoot, file.path);
      mkdirSync(dirname(stagedPath), { recursive: true, mode: 0o700 });
      copyFileSync(sourcePath, stagedPath, constants.COPYFILE_EXCL);
      hardenPrivateLocalPath(stagedPath, "file");
      fsyncFile(stagedPath);
    }
    const stagedManifestPath = join(stageRoot, "manifest.json");
    const stagedSignaturePath = join(stageRoot, "manifest.sig");
    writeExclusiveFile(stagedManifestPath, manifestBytes);
    writeExclusiveFile(stagedSignaturePath, signatureBytes);
    hardenDirectoryTree(stageRoot);

    verifyAgentWalletExecutionBundle({
      bundleRoot: stagedBundleRoot,
      manifestBytes: readBoundedRegular(stagedManifestPath, maxManifestBytes, "staged manifest"),
      signatureBase64: readBoundedRegular(stagedSignaturePath, maxSignatureBytes, "staged signature")
        .toString("utf8").trim(),
      trustPolicy: input.trustPolicy,
    });
    if (manifest.sequence > anchoredSequence) {
      writeSequenceAnchor(targetParent, {
        sequence: manifest.sequence,
        manifestSha256: sourceVerification.manifestSha256,
        keyId: manifest.keyId,
      });
    }
    fsyncDirectory(targetParent);
    renameSync(stageRoot, targetAuthorityRoot);
    activated = true;
    fsyncDirectory(targetParent);

    const activatedBundleRoot = join(targetAuthorityRoot, "bundle");
    const activatedManifestPath = join(targetAuthorityRoot, "manifest.json");
    const activatedSignaturePath = join(targetAuthorityRoot, "manifest.sig");
    verifyAgentWalletExecutionBundle({
      bundleRoot: activatedBundleRoot,
      manifestBytes: readBoundedRegular(activatedManifestPath, maxManifestBytes, "activated manifest"),
      signatureBase64: readBoundedRegular(activatedSignaturePath, maxSignatureBytes, "activated signature")
        .toString("utf8").trim(),
      trustPolicy: input.trustPolicy,
    });
    return {
      bundleRoot: activatedBundleRoot,
      entryPoint: containedPath(activatedBundleRoot, manifest.entryPoint),
      manifestPath: activatedManifestPath,
      signaturePath: activatedSignaturePath,
      trustPolicy: input.trustPolicy,
    };
  } finally {
    if (!activated && existsSync(stageRoot)) {
      rmSync(stageRoot, { recursive: true, force: true });
    }
  }
}

interface ExecutionBundleSequenceAnchor {
  sequence: number;
  manifestSha256: string;
  keyId: string;
}

function readSequenceAnchor(directory: string): number {
  const anchorNames = readdirSync(directory).filter((name) =>
    /^agent-wallet-execution-authority-sequence-[1-9]\d*\.json$/u.test(name)
  );
  let maximum = 0;
  for (const name of anchorNames) {
    const path = join(directory, name);
  const raw = readBoundedRegular(path, 4 * 1024, "rollback sequence anchor").toString("utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Agent Wallet rollback sequence anchor is invalid");
  }
  if (
    !parsed || typeof parsed !== "object" || Array.isArray(parsed)
    || Object.keys(parsed).sort().join(",") !== "keyId,manifestSha256,sequence"
    || !Number.isSafeInteger((parsed as Record<string, unknown>)["sequence"])
    || ((parsed as Record<string, unknown>)["sequence"] as number) < 1
    || typeof (parsed as Record<string, unknown>)["manifestSha256"] !== "string"
    || !/^[a-f0-9]{64}$/u.test((parsed as Record<string, unknown>)["manifestSha256"] as string)
    || typeof (parsed as Record<string, unknown>)["keyId"] !== "string"
    || ((parsed as Record<string, unknown>)["keyId"] as string).length < 1
    || ((parsed as Record<string, unknown>)["keyId"] as string).length > 128
  ) {
    throw new Error("Agent Wallet rollback sequence anchor is invalid");
  }
    const sequence = (parsed as Record<string, unknown>)["sequence"] as number;
    if (name !== `agent-wallet-execution-authority-sequence-${sequence}.json`) {
      throw new Error("Agent Wallet rollback sequence anchor filename is invalid");
    }
    maximum = Math.max(maximum, sequence);
  }
  return maximum;
}

function writeSequenceAnchor(directory: string, anchor: ExecutionBundleSequenceAnchor): void {
  const bytes = Buffer.from(JSON.stringify(anchor), "utf8");
  const path = join(directory, `agent-wallet-execution-authority-sequence-${anchor.sequence}.json`);
  if (existsSync(path)) {
    const existing = readBoundedRegular(path, 4 * 1024, "rollback sequence anchor");
    if (!existing.equals(bytes)) throw new Error("Agent Wallet rollback sequence anchor conflicts with installed history");
    return;
  }
  const temporaryPath = `${path}.${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}.tmp`;
  writeExclusiveFile(temporaryPath, bytes);
  try {
    renameSync(temporaryPath, path);
    hardenPrivateLocalPath(path, "file");
    fsyncFile(path);
    fsyncDirectory(directory);
  } finally {
    if (existsSync(temporaryPath)) rmSync(temporaryPath, { force: true });
  }
}

function readBoundedRegular(path: string, maxBytes: number, description: string): Buffer {
  return readBoundedRegularFile(path, {
    minBytes: 1,
    maxBytes,
    description: `Agent Wallet ${description}`,
  });
}

function writeExclusiveFile(path: string, bytes: Buffer): void {
  writeFileSync(path, bytes, { flag: "wx", mode: 0o600 });
  hardenPrivateLocalPath(path, "file");
  fsyncFile(path);
}

function hardenDirectoryTree(root: string): void {
  const directories = new Set<string>([root, join(root, "bundle")]);
  const manifest = JSON.parse(
    readBoundedRegular(join(root, "manifest.json"), maxManifestBytes, "staged manifest").toString("utf8"),
  ) as AgentWalletExecutionBundleManifest;
  for (const file of manifest.files) {
    let current = dirname(containedPath(join(root, "bundle"), file.path));
    while (containsPath(join(root, "bundle"), current)) {
      directories.add(current);
      if (current === join(root, "bundle")) break;
      current = dirname(current);
    }
  }
  for (const directory of [...directories].sort((left, right) => right.length - left.length)) {
    hardenPrivateLocalPath(directory, "directory");
    fsyncDirectory(directory);
  }
}

function fsyncFile(path: string): void {
  const descriptor = openSync(path, constants.O_RDWR);
  try { fsyncSync(descriptor); } finally { closeSync(descriptor); }
}

function fsyncDirectory(path: string): void {
  if (process.platform === "win32") return;
  const descriptor = openSync(path, constants.O_RDONLY);
  try { fsyncSync(descriptor); } finally { closeSync(descriptor); }
}

function assertRegularDirectory(path: string, description: string): void {
  const metadata = lstatSync(path);
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) throw new Error(`${description} must be a regular directory`);
}

function containedPath(root: string, child: string): string {
  const candidate = resolve(root, child);
  if (!containsPath(root, candidate)) throw new Error("Agent Wallet authority path escapes its reviewed root");
  return candidate;
}

function containsPath(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}
