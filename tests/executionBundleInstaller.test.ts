import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { installAgentWalletExecutionBundle } from "../src/agentWallet/executionBundleInstaller.js";
import {
  agentWalletExecutionBundlePublicKeyFingerprint,
  agentWalletExecutionBundleSignaturePayload,
  canonicalAgentWalletExecutionBundleManifestBytes,
  type AgentWalletExecutionBundleManifest,
} from "../src/agentWallet/executionBundleVerifier.js";
import {
  agentWalletExecutionAuthority,
  createInstalledAgentWalletExecutionAuthorityProviderForTesting,
} from "../src/agentWallet/executionAuthority.js";

beforeEach(() => { process.env.SWEEP_DUST_TEST_ALLOW_UNVERIFIED_PRIVATE_ACL = "1"; });
afterEach(() => { delete process.env.SWEEP_DUST_TEST_ALLOW_UNVERIFIED_PRIVATE_ACL; });

describe("Agent Wallet execution bundle installer", () => {
  it("stages, verifies, hardens, atomically activates, and opens the installed provider", () => {
    const fixture = installerFixture();
    const config = installAgentWalletExecutionBundle(fixture.input);

    expect(config.bundleRoot).toBe(join(fixture.targetRoot, "bundle"));
    expect(readFileSync(config.entryPoint, "utf8")).toBe("console.log('reviewed');\n");
    expect(agentWalletExecutionAuthority(
      undefined,
      createInstalledAgentWalletExecutionAuthorityProviderForTesting(config),
    )).toMatchObject({
      verified: true,
      provenance: { sequence: 12, packageVersion: "5.2.0" },
    });
    expect(JSON.parse(readFileSync(
      join(fixture.root, "agent-wallet-execution-authority-sequence-12.json"),
      "utf8",
    ))).toMatchObject({ sequence: 12, keyId: "reviewer-key-2026" });
  });

  it("fails before activation for tampering and an existing target", () => {
    const tampered = installerFixture();
    writeFileSync(tampered.entryPoint, "console.log('tampered');\n", "utf8");
    expect(() => installAgentWalletExecutionBundle(tampered.input)).toThrow();
    expect(existsSync(tampered.targetRoot)).toBe(false);

    const existing = installerFixture();
    mkdirSync(existing.targetRoot);
    expect(() => installAgentWalletExecutionBundle(existing.input)).toThrow("new absolute path");
  });

  it("rejects a signed bundle below the durable rollback sequence", () => {
    const fixture = installerFixture();
    writeFileSync(
      join(fixture.root, "agent-wallet-execution-authority-sequence-13.json"),
      JSON.stringify({ sequence: 13, manifestSha256: "f".repeat(64), keyId: "reviewer-key-2026" }),
      "utf8",
    );

    expect(() => installAgentWalletExecutionBundle(fixture.input)).toThrow("below the durable anchor");
    expect(existsSync(fixture.targetRoot)).toBe(false);
  });
});

function installerFixture() {
  const root = mkdtempSync(join(tmpdir(), "sweep-dust-authority-installer-"));
  const bundleRoot = join(root, "source-bundle");
  const entryPoint = join(bundleRoot, "dist", "index.js");
  mkdirSync(join(bundleRoot, "dist"), { recursive: true });
  writeFileSync(entryPoint, "console.log('reviewed');\n", "utf8");
  writeFileSync(join(bundleRoot, "package.json"), JSON.stringify({ name: "@metamask/agent-wallet", version: "5.2.0" }), "utf8");
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const files = ["dist/index.js", "package.json"].map((path) => {
    const bytes = readFileSync(join(bundleRoot, path));
    return { path, byteLength: bytes.byteLength, sha256: createHash("sha256").update(bytes).digest("hex") };
  });
  const manifest: AgentWalletExecutionBundleManifest = {
    schemaVersion: 2,
    packageName: "@metamask/agent-wallet",
    packageVersion: "5.2.0",
    platform: process.platform,
    architecture: process.arch,
    nodeRuntime: process.version,
    keyId: "reviewer-key-2026",
    validFromUnixSeconds: 1_700_000_000,
    validUntilUnixSeconds: 1_730_000_000,
    sequence: 12,
    entryPoint: "dist/index.js",
    files,
  };
  const manifestBytes = canonicalAgentWalletExecutionBundleManifestBytes(manifest);
  const signature = sign(null, agentWalletExecutionBundleSignaturePayload(manifestBytes), privateKey).toString("base64");
  const manifestPath = join(root, "manifest.json");
  const signaturePath = join(root, "manifest.sig");
  writeFileSync(manifestPath, manifestBytes);
  writeFileSync(signaturePath, signature, "utf8");
  const trustPolicy = {
    publicKeyPem,
    publicKeyFingerprintSha256: agentWalletExecutionBundlePublicKeyFingerprint(publicKeyPem),
    expectedPackageName: "@metamask/agent-wallet",
    expectedPackageVersion: "5.2.0",
    expectedPlatform: process.platform,
    expectedArchitecture: process.arch,
    expectedNodeRuntime: process.version,
    trustedKeyId: manifest.keyId,
    revokedKeyIds: [],
    nowUnixSeconds: 1_715_000_000,
    minimumSequence: 12,
    expectedEntryPoint: "dist/index.js",
  };
  const targetRoot = join(root, "installed-authority");
  return {
    root,
    entryPoint,
    targetRoot,
    input: { sourceBundleRoot: bundleRoot, sourceManifestPath: manifestPath, sourceSignaturePath: signaturePath, targetAuthorityRoot: targetRoot, trustPolicy },
  };
}
