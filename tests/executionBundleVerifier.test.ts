import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  agentWalletExecutionBundlePublicKeyFingerprint,
  agentWalletExecutionBundleSignaturePayload,
  canonicalAgentWalletExecutionBundleManifestBytes,
  verifyAgentWalletExecutionBundle,
  type AgentWalletExecutionBundleManifest,
  type AgentWalletExecutionBundleManifestFile,
  type AgentWalletExecutionBundleTrustPolicy,
} from "../src/agentWallet/executionBundleVerifier.js";

describe("Agent Wallet execution bundle verifier", () => {
  it("verifies a canonical domain-separated Ed25519 manifest over the exact file tree", () => {
    const fixture = createFixture();

    const result = verifyFixture(fixture);

    expect(result).toEqual({
      verified: true,
      packageName: "@metamask/agent-wallet",
      packageVersion: "5.2.0",
      platform: process.platform,
      architecture: process.arch,
      nodeRuntime: process.version,
      keyId: "reviewer-key-2026-01",
      validFromUnixSeconds: 1_800_000_000,
      validUntilUnixSeconds: 1_831_536_000,
      sequence: 7,
      entryPoint: "dist/index.js",
      fileCount: 3,
      totalByteLength: fixture.manifest.files.reduce((total, file) => total + file.byteLength, 0),
      manifestSha256: createHash("sha256").update(fixture.manifestBytes).digest("hex"),
      publicKeyFingerprintSha256: fixture.trustPolicy.publicKeyFingerprintSha256,
    });
  });

  it("requires the signature domain and exact trusted key fingerprint", () => {
    const fixture = createFixture();
    const signatureWithoutDomain = sign(null, fixture.manifestBytes, fixture.privateKey).toString("base64");

    expect(() => verifyFixture(fixture, { signatureBase64: signatureWithoutDomain }))
      .toThrow(/signature verification failed/u);
    expect(() => verifyFixture(fixture, {
      trustPolicy: {
        ...fixture.trustPolicy,
        publicKeyFingerprintSha256: "0".repeat(64),
      },
    })).toThrow(/fingerprint is not trusted/u);
  });

  it.each([
    ["package version", { expectedPackageVersion: "6.0.0" }, /version does not match/u],
    ["platform", { expectedPlatform: "linux-x64-node24" }, /platform does not match/u],
    ["architecture", { expectedArchitecture: "unsupported-arch" }, /architecture does not match/u],
    ["Node runtime", { expectedNodeRuntime: "v0.0.0" }, /Node runtime does not match/u],
    ["key id", { trustedKeyId: "another-key" }, /key id does not match/u],
    ["entrypoint", { expectedEntryPoint: "dist/other.js" }, /entrypoint does not match/u],
  ] as const)("rejects a signed manifest with a %s policy mismatch", (_label, override, expected) => {
    const fixture = createFixture();

    expect(() => verifyFixture(fixture, {
      trustPolicy: { ...fixture.trustPolicy, ...override },
    })).toThrow(expected);
  });

  it.each([
    ["traversal", "../outside.js", /path is unsafe/u],
    ["POSIX absolute", "/outside.js", /path is unsafe/u],
    ["Windows absolute", "C:\\outside.js", /path is unsafe/u],
    ["UNC absolute", "\\\\server\\share\\outside.js", /path is unsafe/u],
  ] as const)("rejects a signed manifest containing a %s path", (_label, unsafePath, expected) => {
    const fixture = createFixture();
    const manifest = cloneManifest(fixture.manifest);
    manifest.files[0] = { ...manifest.files[0]!, path: unsafePath };
    manifest.files.sort((left, right) => left.path.localeCompare(right.path));

    expect(() => verifyRawManifest(fixture, JSON.stringify(manifest)))
      .toThrow(expected);
  });

  it("rejects duplicate paths and Windows case-colliding paths", () => {
    const duplicateFixture = createFixture();
    const duplicateManifest = cloneManifest(duplicateFixture.manifest);
    duplicateManifest.files.splice(1, 0, { ...duplicateManifest.files[0]! });

    expect(() => verifyRawManifest(duplicateFixture, JSON.stringify(duplicateManifest)))
      .toThrow(/duplicate paths/u);

    const collisionFixture = createFixture();
    const collisionManifest = cloneManifest(collisionFixture.manifest);
    collisionManifest.files.splice(1, 0, {
      ...collisionManifest.files[0]!,
      path: collisionManifest.files[0]!.path.toUpperCase(),
    });
    collisionManifest.files.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);

    expect(() => verifyRawManifest(collisionFixture, JSON.stringify(collisionManifest)))
      .toThrow(/Windows path collision/u);
  });

  it("rejects malformed schema version, signature encoding, and non-canonical JSON", () => {
    const fixture = createFixture();
    const wrongVersion = { ...fixture.manifest, schemaVersion: 1 };

    expect(() => verifyRawManifest(fixture, JSON.stringify(wrongVersion)))
      .toThrow(/version is unsupported/u);
    expect(() => verifyFixture(fixture, { signatureBase64: "not-a-signature" }))
      .toThrow(/signature encoding is invalid/u);
    expect(() => verifyRawManifest(fixture, JSON.stringify(fixture.manifest, null, 2)))
      .toThrow(/manifest is not canonical/u);
    expect(() => verifyRawManifest(fixture, JSON.stringify({ ...fixture.manifest, unexpected: true })))
      .toThrow(/schema is invalid/u);
  });

  it("rejects expired, revoked, and rollback execution manifests", () => {
    const fixture = createFixture();
    expect(() => verifyFixture(fixture, {
      trustPolicy: { ...fixture.trustPolicy, nowUnixSeconds: fixture.manifest.validUntilUnixSeconds },
    })).toThrow(/outside its validity window/u);
    expect(() => verifyFixture(fixture, {
      trustPolicy: { ...fixture.trustPolicy, revokedKeyIds: [fixture.manifest.keyId] },
    })).toThrow(/signing key is revoked/u);
    expect(() => verifyFixture(fixture, {
      trustPolicy: { ...fixture.trustPolicy, minimumSequence: fixture.manifest.sequence + 1 },
    })).toThrow(/rollback sequence is stale/u);
  });

  it("rejects missing, extra, changed-length, and changed-hash files", () => {
    const missing = createFixture();
    unlinkSync(join(missing.root, "node_modules", "tiny-dependency", "index.js"));
    expect(() => verifyFixture(missing)).toThrow(/file set does not match/u);

    const extra = createFixture();
    writeFileSync(join(extra.root, "extra.js"), "export {};\n", "utf8");
    expect(() => verifyFixture(extra)).toThrow(/file set does not match/u);

    const changedLength = createFixture();
    writeFileSync(join(changedLength.root, "dist", "index.js"), "export const changed = true;\n", "utf8");
    expect(() => verifyFixture(changedLength)).toThrow(/file length does not match/u);

    const changedHash = createFixture();
    const entryPoint = join(changedHash.root, "dist", "index.js");
    const original = readFileSync(entryPoint);
    writeFileSync(entryPoint, Buffer.from(original.map((byte, index) => index === 0 ? byte ^ 1 : byte)));
    expect(() => verifyFixture(changedHash)).toThrow(/file hash does not match/u);
  });

  it("rejects a symlink or reparse-point escape and a linked bundle root", () => {
    const fixture = createFixture();
    const outside = mkdtempSync(join(tmpdir(), "sweep-agent-wallet-outside-"));
    writeFileSync(join(outside, "outside.js"), "export {};\n", "utf8");
    const linkedPath = join(fixture.root, "linked-outside");
    symlinkSync(outside, linkedPath, process.platform === "win32" ? "junction" : "dir");

    expect(() => verifyFixture(fixture)).toThrow(/symbolic link or reparse point/u);

    const linkedRoot = join(tmpdir(), `sweep-agent-wallet-root-link-${process.pid}-${Date.now()}`);
    symlinkSync(fixture.root, linkedRoot, process.platform === "win32" ? "junction" : "dir");
    try {
      expect(() => verifyFixture(fixture, { bundleRoot: linkedRoot }))
        .toThrow(/root must not traverse a link or reparse point/u);
    } finally {
      unlinkSync(linkedRoot);
    }
  });

  it("rejects a hard-linked file when link count is detectable", () => {
    const fixture = createFixture();
    const original = join(fixture.root, "dist", "index.js");
    const hardLink = join(fixture.root, "dist", "linked-index.js");
    linkSync(original, hardLink);

    expect(() => verifyFixture(fixture)).toThrow(/hard-linked file/u);
  });

  it("fails closed and deterministically for seeded signed malformed manifests", () => {
    const fixture = createFixture();
    const random = seededRandom(0xb00d1e);
    for (let index = 0; index < 300; index += 1) {
      const rawManifest = randomManifestText(random);
      expect(verifierOutcome(fixture, rawManifest)).toEqual(verifierOutcome(fixture, rawManifest));
    }
  });
});

interface Fixture {
  root: string;
  privateKey: KeyObject;
  manifest: AgentWalletExecutionBundleManifest;
  manifestBytes: Buffer;
  signatureBase64: string;
  trustPolicy: AgentWalletExecutionBundleTrustPolicy;
}

function createFixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), "sweep-agent-wallet-execution-bundle-"));
  mkdirSync(join(root, "dist"), { recursive: true });
  mkdirSync(join(root, "node_modules", "tiny-dependency"), { recursive: true });
  writeFileSync(join(root, "dist", "index.js"), "export const cli = true;\n", "utf8");
  writeFileSync(join(root, "node_modules", "tiny-dependency", "index.js"), "export const dependency = true;\n", "utf8");
  writeFileSync(
    join(root, "package.json"),
    `${JSON.stringify({ name: "@metamask/agent-wallet", version: "5.2.0" })}\n`,
    "utf8",
  );

  const manifest: AgentWalletExecutionBundleManifest = {
    schemaVersion: 2,
    packageName: "@metamask/agent-wallet",
    packageVersion: "5.2.0",
    platform: process.platform,
    architecture: process.arch,
    nodeRuntime: process.version,
    keyId: "reviewer-key-2026-01",
    validFromUnixSeconds: 1_800_000_000,
    validUntilUnixSeconds: 1_831_536_000,
    sequence: 7,
    entryPoint: "dist/index.js",
    files: [
      manifestFile(root, "dist/index.js"),
      manifestFile(root, "node_modules/tiny-dependency/index.js"),
      manifestFile(root, "package.json"),
    ],
  };
  const manifestBytes = canonicalAgentWalletExecutionBundleManifestBytes(manifest);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const trustPolicy: AgentWalletExecutionBundleTrustPolicy = {
    publicKeyPem,
    publicKeyFingerprintSha256: agentWalletExecutionBundlePublicKeyFingerprint(publicKeyPem),
    expectedPackageName: manifest.packageName,
    expectedPackageVersion: manifest.packageVersion,
    expectedPlatform: manifest.platform,
    expectedArchitecture: manifest.architecture,
    expectedNodeRuntime: manifest.nodeRuntime,
    trustedKeyId: manifest.keyId,
    revokedKeyIds: [],
    nowUnixSeconds: 1_800_000_100,
    minimumSequence: manifest.sequence,
    expectedEntryPoint: manifest.entryPoint,
  };
  return {
    root,
    privateKey,
    manifest,
    manifestBytes,
    signatureBase64: sign(
      null,
      agentWalletExecutionBundleSignaturePayload(manifestBytes),
      privateKey,
    ).toString("base64"),
    trustPolicy,
  };
}

function manifestFile(root: string, path: string): AgentWalletExecutionBundleManifestFile {
  const bytes = readFileSync(join(root, ...path.split("/")));
  return {
    path,
    byteLength: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

function verifyFixture(
  fixture: Fixture,
  overrides: Partial<{
    bundleRoot: string;
    signatureBase64: string;
    trustPolicy: AgentWalletExecutionBundleTrustPolicy;
  }> = {},
) {
  return verifyAgentWalletExecutionBundle({
    bundleRoot: overrides.bundleRoot ?? fixture.root,
    manifestBytes: fixture.manifestBytes,
    signatureBase64: overrides.signatureBase64 ?? fixture.signatureBase64,
    trustPolicy: overrides.trustPolicy ?? fixture.trustPolicy,
  });
}

function verifyRawManifest(fixture: Fixture, rawManifest: string) {
  const manifestBytes = Buffer.from(rawManifest, "utf8");
  return verifyAgentWalletExecutionBundle({
    bundleRoot: fixture.root,
    manifestBytes,
    signatureBase64: sign(
      null,
      agentWalletExecutionBundleSignaturePayload(manifestBytes),
      fixture.privateKey,
    ).toString("base64"),
    trustPolicy: fixture.trustPolicy,
  });
}

function cloneManifest(manifest: AgentWalletExecutionBundleManifest): AgentWalletExecutionBundleManifest {
  return structuredClone(manifest);
}

function verifierOutcome(fixture: Fixture, rawManifest: string): Record<string, unknown> {
  try {
    const result = verifyRawManifest(fixture, rawManifest);
    return { result: "ok", manifestSha256: result.manifestSha256, fileCount: result.fileCount };
  } catch (error) {
    return {
      result: "error",
      name: error instanceof Error ? error.name : "non-error",
      message: error instanceof Error ? error.message : "non-error",
    };
  }
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function randomManifestText(random: () => number): string {
  const paths = ["dist/index.js", "../escape.js", "/absolute.js", "DIST/INDEX.JS", "", "node_modules/x.js"];
  const manifest = {
    schemaVersion: Math.floor(random() * 4),
    packageName: random() < 0.5 ? "@metamask/agent-wallet" : "untrusted",
    packageVersion: random() < 0.5 ? "5.2.0" : `${Math.floor(random() * 10)}.0.0`,
    platform: random() < 0.5 ? "win32-x64-node24" : "other",
    entryPoint: paths[Math.floor(random() * paths.length)],
    files: Array.from({ length: Math.floor(random() * 8) }, () => ({
      path: paths[Math.floor(random() * paths.length)],
      byteLength: Math.floor(random() * 1_000),
      sha256: random() < 0.5 ? "a".repeat(64) : "not-a-hash",
    })),
  };
  const encoded = JSON.stringify(manifest);
  return random() < 0.15 ? `${encoded.slice(0, Math.floor(random() * encoded.length))}{` : encoded;
}
