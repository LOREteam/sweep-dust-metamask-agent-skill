import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  agentWalletExecutionAuthority,
  agentWalletExecutionAuthorityBlocker,
  agentWalletExecutionAuthorityReasonCode,
  createInstalledAgentWalletExecutionAuthorityProviderForTesting,
  persistedAgentWalletExecutionAuthorityProvenance,
} from "../src/agentWallet/executionAuthority.js";
import {
  agentWalletExecutionBundlePublicKeyFingerprint,
  agentWalletExecutionBundleSignaturePayload,
  canonicalAgentWalletExecutionBundleManifestBytes,
  type AgentWalletExecutionBundleManifest,
} from "../src/agentWallet/executionBundleVerifier.js";

describe("installed Agent Wallet execution authority", () => {
  it("keeps the production authority fail-closed without an external compile-time trust root", () => {
    const authority = agentWalletExecutionAuthority();

    expect(authority).toEqual({
      verified: false,
      blocker: agentWalletExecutionAuthorityBlocker,
      reasonCode: agentWalletExecutionAuthorityReasonCode,
      recoveryAction: "install_verified_agent_wallet_bundle",
    });
  });

  it("verifies a fixed installed proof and returns bounded provenance", () => {
    const fixture = createInstalledAuthorityFixture();

    const authority = agentWalletExecutionAuthority(undefined, fixture.provider);

    expect(authority).toMatchObject({
      verified: true,
      provenance: {
        source: "installed-signed-bundle",
        packageName: "@metamask/agent-wallet",
        packageVersion: "5.2.0",
        platform: fixture.platform,
        architecture: process.arch,
        nodeRuntime: process.version,
        keyId: "reviewer-key-2026-01",
        sequence: 7,
        entryPoint: "dist/index.js",
        fileCount: 2,
        publicKeyFingerprintSha256: fixture.publicKeyFingerprintSha256,
      },
    });
    expect(authority.blocker).toBeUndefined();
    const persisted = persistedAgentWalletExecutionAuthorityProvenance(authority);
    expect(persisted).toMatchObject({
      source: "installed-signed-bundle",
      packageVersion: "5.2.0",
      sequence: 7,
      manifestSha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
    });
    expect(persisted).not.toHaveProperty("entryPoint");
  });

  it("does not persist provenance for the fail-closed production authority", () => {
    expect(persistedAgentWalletExecutionAuthorityProvenance()).toBeUndefined();
  });

  it("freshly rejects bundle mutation and an entrypoint outside the signed target", () => {
    const fixture = createInstalledAuthorityFixture();
    expect(agentWalletExecutionAuthority(undefined, fixture.provider).verified).toBe(true);

    writeFileSync(fixture.entryPoint, "console.log('mutated');\n", "utf8");
    expect(agentWalletExecutionAuthority(undefined, fixture.provider)).toMatchObject({
      verified: false,
      reasonCode: agentWalletExecutionAuthorityReasonCode,
    });

    const fresh = createInstalledAuthorityFixture();
    expect(agentWalletExecutionAuthority({
      bundleRoot: fresh.bundleRoot,
      entryPoint: join(fresh.bundleRoot, "package.json"),
    }, fresh.provider).verified).toBe(false);

    const copiedBundleRoot = join(dirname(fresh.bundleRoot), "bundle-copy");
    cpSync(fresh.bundleRoot, copiedBundleRoot, { recursive: true });
    expect(agentWalletExecutionAuthority({
      bundleRoot: copiedBundleRoot,
      entryPoint: join(copiedBundleRoot, "dist", "index.js"),
    }, fresh.provider).verified).toBe(false);
  });

  it("rejects a replaced installed signature without exposing verifier diagnostics", () => {
    const fixture = createInstalledAuthorityFixture();
    expect(agentWalletExecutionAuthority(undefined, fixture.provider).verified).toBe(true);

    writeFileSync(fixture.signaturePath, "A".repeat(88), "utf8");

    expect(agentWalletExecutionAuthority(undefined, fixture.provider)).toEqual({
      verified: false,
      blocker: agentWalletExecutionAuthorityBlocker,
      reasonCode: agentWalletExecutionAuthorityReasonCode,
      recoveryAction: "install_verified_agent_wallet_bundle",
    });
  });
});

function createInstalledAuthorityFixture() {
  const root = mkdtempSync(join(tmpdir(), "sweep-dust-installed-authority-"));
  const bundleRoot = join(root, "bundle");
  const entryPoint = join(bundleRoot, "dist", "index.js");
  const packageJsonPath = join(bundleRoot, "package.json");
  mkdirSync(dirname(entryPoint), { recursive: true });
  writeFileSync(entryPoint, "console.log('reviewed');\n", "utf8");
  writeFileSync(
    packageJsonPath,
    '{"name":"@metamask/agent-wallet","version":"5.2.0"}',
    "utf8",
  );
  const files = ["dist/index.js", "package.json"].map((path) => {
    const bytes = readFileSync(join(bundleRoot, ...path.split("/")));
    return {
      path,
      byteLength: bytes.byteLength,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
  });
  const platform = process.platform;
  const manifest: AgentWalletExecutionBundleManifest = {
    schemaVersion: 2,
    packageName: "@metamask/agent-wallet",
    packageVersion: "5.2.0",
    platform,
    architecture: process.arch,
    nodeRuntime: process.version,
    keyId: "reviewer-key-2026-01",
    validFromUnixSeconds: 1_800_000_000,
    validUntilUnixSeconds: 1_831_536_000,
    sequence: 7,
    entryPoint: "dist/index.js",
    files,
  };
  const manifestBytes = canonicalAgentWalletExecutionBundleManifestBytes(manifest);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const publicKeyFingerprintSha256 = agentWalletExecutionBundlePublicKeyFingerprint(publicKeyPem);
  const manifestPath = join(root, "manifest.json");
  const signaturePath = join(root, "manifest.sig");
  writeFileSync(manifestPath, manifestBytes);
  writeFileSync(
    signaturePath,
    sign(null, agentWalletExecutionBundleSignaturePayload(manifestBytes), privateKey).toString("base64"),
    "utf8",
  );
  return {
    bundleRoot,
    entryPoint,
    signaturePath,
    platform,
    publicKeyFingerprintSha256,
    provider: createInstalledAgentWalletExecutionAuthorityProviderForTesting({
      bundleRoot,
      entryPoint,
      manifestPath,
      signaturePath,
      trustPolicy: {
        publicKeyPem,
        publicKeyFingerprintSha256,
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
      },
    }),
  };
}
