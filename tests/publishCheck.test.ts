import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { buildReleaseBundle } from "../src/cli/releaseBundle.js";
import { signReleaseBundle } from "../src/cli/releaseBundleSignature.js";
import { createBundleRoot } from "./helpers/releaseBundleFixture.js";
import { safeTestEnv } from "./helpers/safeTestEnv.js";

interface PublisherPolicy {
  trustedReleasePublisherFingerprintsSha256: readonly string[];
  revokedReleasePublisherFingerprintsSha256: readonly string[];
  trustedIndependentReviewFingerprintsSha256?: readonly string[];
  trustedCrossPlatformEvidenceFingerprintsSha256?: readonly string[];
  revokedReleaseEvidenceFingerprintsSha256?: readonly string[];
}

describe("offline publication gate", () => {
  afterEach(() => {
    vi.doUnmock("../src/config/releasePublisherTrust.js");
    vi.resetModules();
  });

  it("accepts an exact guard-mode-consent-bound bundle signed by the compiled trusted publisher", async () => {
    const fixture = createFixture();
    const signedBundle = signFixture(fixture);
    writePublicationEvidence(fixture, signedBundle);
    const publishCheck = await importWithPolicy({
      trustedReleasePublisherFingerprintsSha256: [fixture.publicKeyFingerprint],
      revokedReleasePublisherFingerprintsSha256: [],
      trustedIndependentReviewFingerprintsSha256: [fixture.reviewKey.fingerprint],
      trustedCrossPlatformEvidenceFingerprintsSha256: [fixture.matrixKey.fingerprint],
    });

    const output = publishCheck.runPublishCheckCli({
      argv: [
        "--bundle",
        fixture.bundleDir,
        "--signature",
        fixture.signaturePath,
        "--public-key",
        fixture.publicKeyPath,
        "--root",
        fixture.rootDir,
        "--independent-review",
        fixture.reviewAttestationPath,
        "--independent-review-public-key",
        fixture.reviewKey.publicKeyPath,
        "--cross-platform-evidence",
        fixture.matrixAttestationPath,
        "--cross-platform-public-key",
        fixture.matrixKey.publicKeyPath,
      ],
    });

    expect(JSON.parse(output)).toEqual({
      ok: true,
      artifactType: "release-bundle",
      executionMode: "guard-mode-consent-bound",
      requiresExternalAgentWalletAuthority: true,
      alg: "ed25519",
      manifestSha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
      manifestByteLength: expect.any(Number),
      bundleFileCount: expect.any(Number),
      publisherFingerprintSha256: fixture.publicKeyFingerprint,
      independentReviewFingerprintSha256: fixture.reviewKey.fingerprint,
      crossPlatformEvidenceFingerprintSha256: fixture.matrixKey.fingerprint,
      crossPlatformRunCount: 6,
    });
    expect(output).not.toContain(fixture.bundleDir);
    expect(output).not.toContain(fixture.signaturePath);
    expect(output).not.toContain(fixture.publicKeyPath);
    expect(output).not.toContain(fixture.reviewAttestationPath);
    expect(output).not.toContain(fixture.matrixAttestationPath);
  });

  it("rejects publication when independently signed exact-bundle and matrix evidence is absent", async () => {
    const fixture = createFixture();
    signFixture(fixture);
    const publishCheck = await importWithPolicy({
      trustedReleasePublisherFingerprintsSha256: [fixture.publicKeyFingerprint],
      revokedReleasePublisherFingerprintsSha256: [],
      trustedIndependentReviewFingerprintsSha256: [fixture.reviewKey.fingerprint],
      trustedCrossPlatformEvidenceFingerprintsSha256: [fixture.matrixKey.fingerprint],
    });

    expect(() => publishCheck.runPublishCheckCli({
      argv: [
        "--bundle",
        fixture.bundleDir,
        "--signature",
        fixture.signaturePath,
        "--public-key",
        fixture.publicKeyPath,
      ],
    })).toThrow("independent review and cross-platform evidence");
  });

  it("rejects an incomplete OS and Node evidence matrix", async () => {
    const fixture = createFixture();
    const signedBundle = signFixture(fixture);
    writePublicationEvidence(fixture, signedBundle, { omitLastMatrixRun: true });
    const publishCheck = await importWithPolicy({
      trustedReleasePublisherFingerprintsSha256: [fixture.publicKeyFingerprint],
      revokedReleasePublisherFingerprintsSha256: [],
      trustedIndependentReviewFingerprintsSha256: [fixture.reviewKey.fingerprint],
      trustedCrossPlatformEvidenceFingerprintsSha256: [fixture.matrixKey.fingerprint],
    });

    expect(() => runPublishCheckWithEvidence(publishCheck, fixture)).toThrow(
      "Cross-platform evidence must contain the exact required OS and Node matrix",
    );
  });

  it("rejects an independent review signed by the publisher key", async () => {
    const fixture = createFixture();
    const signedBundle = signFixture(fixture);
    writePublicationEvidence(fixture, signedBundle, { reviewKey: fixture.publisherKey });
    const publishCheck = await importWithPolicy({
      trustedReleasePublisherFingerprintsSha256: [fixture.publicKeyFingerprint],
      revokedReleasePublisherFingerprintsSha256: [],
      trustedIndependentReviewFingerprintsSha256: [fixture.publicKeyFingerprint],
      trustedCrossPlatformEvidenceFingerprintsSha256: [fixture.matrixKey.fingerprint],
    });

    expect(() => publishCheck.runPublishCheckCli({
      argv: [
        "--bundle",
        fixture.bundleDir,
        "--signature",
        fixture.signaturePath,
        "--public-key",
        fixture.publicKeyPath,
        "--independent-review",
        fixture.reviewAttestationPath,
        "--independent-review-public-key",
        fixture.publisherKey.publicKeyPath,
        "--cross-platform-evidence",
        fixture.matrixAttestationPath,
        "--cross-platform-public-key",
        fixture.matrixKey.publicKeyPath,
      ],
    })).toThrow(
      "Independent review signer must differ from the release publisher",
    );
  });

  it("rejects a self-signed bundle under an unknown caller-supplied key", async () => {
    const fixture = createFixture();
    signFixture(fixture);
    const publishCheck = await importWithPolicy({
      trustedReleasePublisherFingerprintsSha256: ["0".repeat(64)],
      revokedReleasePublisherFingerprintsSha256: [],
    });

    expect(() => publishCheck.runPublishCheckCli({
      argv: [
        "--bundle",
        fixture.bundleDir,
        "--signature",
        fixture.signaturePath,
        "--public-key",
        fixture.publicKeyPath,
      ],
    })).toThrow("Release publisher key is not trusted");
  });

  it("rejects a revoked publisher even when the fingerprint remains trusted", async () => {
    const fixture = createFixture();
    signFixture(fixture);
    const publishCheck = await importWithPolicy({
      trustedReleasePublisherFingerprintsSha256: [fixture.publicKeyFingerprint],
      revokedReleasePublisherFingerprintsSha256: [fixture.publicKeyFingerprint],
    });

    expect(() => publishCheck.runPublishCheckCli({
      argv: [
        "--bundle",
        fixture.bundleDir,
        "--signature",
        fixture.signaturePath,
        "--public-key",
        fixture.publicKeyPath,
      ],
    })).toThrow("Release publisher key is revoked");
  });

  it("rejects a missing detached signature", async () => {
    const fixture = createFixture();
    const publishCheck = await importWithPolicy({
      trustedReleasePublisherFingerprintsSha256: [fixture.publicKeyFingerprint],
      revokedReleasePublisherFingerprintsSha256: [],
    });

    expect(() => publishCheck.runPublishCheckCli({
      argv: [
        "--bundle",
        fixture.bundleDir,
        "--signature",
        fixture.signaturePath,
        "--public-key",
        fixture.publicKeyPath,
      ],
    })).toThrow("Unable to read bounded release signature artifact");
  });

  it("rejects a signed bundle manifest that claims executable mode", async () => {
    const fixture = createFixture();
    const manifestPath = join(fixture.bundleDir, "release-manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
    manifest["executionMode"] = "executable";
    const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
    writeFileSync(manifestPath, manifestBytes);
    writeFileSync(fixture.signaturePath, `${JSON.stringify({
      schemaVersion: 1,
      alg: "ed25519",
      signedFile: "release-manifest.json",
      manifestSha256: createHash("sha256").update(manifestBytes).digest("hex"),
      manifestByteLength: manifestBytes.byteLength,
      signature: sign(null, manifestBytes, fixture.privateKeyPem).toString("base64"),
    }, null, 2)}\n`);
    const publishCheck = await importWithPolicy({
      trustedReleasePublisherFingerprintsSha256: [fixture.publicKeyFingerprint],
      revokedReleasePublisherFingerprintsSha256: [],
    });

    expect(() => publishCheck.runPublishCheckCli({
      argv: [
        "--bundle",
        fixture.bundleDir,
        "--signature",
        fixture.signaturePath,
        "--public-key",
        fixture.publicKeyPath,
      ],
    })).toThrow("Release bundle integrity verification failed");
  });

  it("fails closed when no publisher fingerprint is compiled into the build", async () => {
    const fixture = createFixture();
    signFixture(fixture);
    const publishCheck = await importWithPolicy({
      trustedReleasePublisherFingerprintsSha256: [],
      revokedReleasePublisherFingerprintsSha256: [],
    });

    expect(() => publishCheck.runPublishCheckCli({
      argv: [
        "--bundle",
        fixture.bundleDir,
        "--signature",
        fixture.signaturePath,
        "--public-key",
        fixture.publicKeyPath,
      ],
    })).toThrow("No trusted release publisher fingerprint is compiled into this build");
  });
  it("prints complete flag usage on --help", () => {
    const result = spawnSync(process.execPath, [
      "node_modules/tsx/dist/cli.mjs",
      "src/publishCheck.ts",
      "--help",
    ], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: safeTestEnv(),
      timeout: 5_000,
    });

    expect(result.status).toBe(0);
    for (const flag of [
      "--bundle",
      "--signature",
      "--public-key",
      "--independent-review",
      "--independent-review-public-key",
      "--cross-platform-evidence",
      "--cross-platform-public-key",
      "--root",
    ]) {
      expect(result.stdout).toContain(flag);
    }
  });
});

async function importWithPolicy(policy: PublisherPolicy) {
  vi.resetModules();
  vi.doMock("../src/config/releasePublisherTrust.js", () => ({
    trustedIndependentReviewFingerprintsSha256: ["1".repeat(64)],
    trustedCrossPlatformEvidenceFingerprintsSha256: ["2".repeat(64)],
    revokedReleaseEvidenceFingerprintsSha256: [],
    ...policy,
  }));
  return import("../src/cli/publishCheck.js");
}

interface TestKey {
  privateKeyPem: string;
  publicKeyPem: string;
  publicKeyPath: string;
  fingerprint: string;
}

interface PublishFixture {
  rootDir: string;
  bundleDir: string;
  signaturePath: string;
  publicKeyPath: string;
  privateKeyPem: string;
  publicKeyPem: string;
  publicKeyFingerprint: string;
  publisherKey: TestKey;
  reviewKey: TestKey;
  matrixKey: TestKey;
  reviewAttestationPath: string;
  matrixAttestationPath: string;
}

function createFixture(): PublishFixture {
  const rootDir = createBundleRoot();
  const bundle = buildReleaseBundle({
    rootDir,
    outputDir: join(rootDir, ".release"),
    generatedAtUnixSeconds: 777,
  });
  const publisherKey = createTestKey(rootDir, "release-publisher");
  const reviewKey = createTestKey(rootDir, "independent-reviewer");
  const matrixKey = createTestKey(rootDir, "cross-platform-evidence");
  return {
    rootDir,
    bundleDir: bundle.packagePath,
    signaturePath: `${bundle.packagePath}.sig.json`,
    publicKeyPath: publisherKey.publicKeyPath,
    privateKeyPem: publisherKey.privateKeyPem,
    publicKeyPem: publisherKey.publicKeyPem,
    publicKeyFingerprint: publisherKey.fingerprint,
    publisherKey,
    reviewKey,
    matrixKey,
    reviewAttestationPath: join(rootDir, "independent-review.attestation.json"),
    matrixAttestationPath: join(rootDir, "cross-platform.attestation.json"),
  };
}

function signFixture(fixture: ReturnType<typeof createFixture>): ReturnType<typeof signReleaseBundle> {
  return signReleaseBundle({
    bundleDir: fixture.bundleDir,
    signaturePath: fixture.signaturePath,
    privateKeyPem: fixture.privateKeyPem,
  });
}

function createTestKey(rootDir: string, name: string): TestKey {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const publicKeyPath = join(rootDir, `${name}-public.pem`);
  writeFileSync(publicKeyPath, publicKeyPem, { encoding: "utf8", mode: 0o600 });
  return {
    privateKeyPem,
    publicKeyPem,
    publicKeyPath,
    fingerprint: createHash("sha256")
      .update(publicKey.export({ type: "spki", format: "der" }))
      .digest("hex"),
  };
}

function writePublicationEvidence(
  fixture: PublishFixture,
  signedBundle: ReturnType<typeof signReleaseBundle>,
  options: { omitLastMatrixRun?: boolean; reviewKey?: TestKey } = {},
): void {
  const manifest = JSON.parse(
    readFileSync(join(fixture.bundleDir, "release-manifest.json"), "utf8"),
  ) as { files: Array<{ path: string; sha256: string }> };
  const sbomSha256 = requiredManifestHash(manifest, "sbom.cdx.json");
  const skillPackageSha256 = requiredManifestHash(
    manifest,
    "skills/sweep-dust/runtime/runtime-manifest.json",
  );
  const reviewPayload = {
    schemaVersion: 1,
    kind: "independent-exact-bundle-review",
    manifestSha256: signedBundle.manifestSha256,
    manifestByteLength: signedBundle.manifestByteLength,
    bundleFileCount: signedBundle.bundleFileCount,
    verdict: "pass",
  };
  writeSignedAttestation(
    fixture.reviewAttestationPath,
    reviewPayload,
    options.reviewKey ?? fixture.reviewKey,
  );

  const matrixIdentities = [
    ["ubuntu-latest", "22.18.0"],
    ["ubuntu-latest", "24"],
    ["windows-latest", "22.18.0"],
    ["windows-latest", "24"],
    ["macos-latest", "22.18.0"],
    ["macos-latest", "24"],
  ] as const;
  const identities = options.omitLastMatrixRun ? matrixIdentities.slice(0, -1) : matrixIdentities;
  const matrixPayload = {
    schemaVersion: 1,
    kind: "cross-platform-runtime-evidence",
    manifestSha256: signedBundle.manifestSha256,
    manifestByteLength: signedBundle.manifestByteLength,
    bundleFileCount: signedBundle.bundleFileCount,
    runs: identities.map(([os, nodeVersion]) => ({
      os,
      nodeVersion,
      sourceDigestSha256: "1".repeat(64),
      skillPackageDigestSha256: skillPackageSha256,
      releaseBundleDigestSha256: signedBundle.manifestSha256,
      sbomDigestSha256: sbomSha256,
      checks: [
        "build",
        "full-offline-tests",
        "security-audit",
        "skill-package-verification",
        "release-bundle-verification",
        "launcher",
        "permissions",
      ],
      status: "pass",
    })),
  };
  writeSignedAttestation(fixture.matrixAttestationPath, matrixPayload, fixture.matrixKey);
}

function writeSignedAttestation(path: string, payload: unknown, key: TestKey): void {
  const payloadBytes = Buffer.from(JSON.stringify(payload), "utf8");
  writeFileSync(path, `${JSON.stringify({
    schemaVersion: 1,
    alg: "ed25519",
    payloadBase64: payloadBytes.toString("base64"),
    signature: sign(null, payloadBytes, key.privateKeyPem).toString("base64"),
  }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
}

function requiredManifestHash(
  manifest: { files: Array<{ path: string; sha256: string }> },
  path: string,
): string {
  const entry = manifest.files.find((file) => file.path === path);
  if (!entry) {
    throw new Error(`Missing fixture manifest entry: ${path}`);
  }
  return entry.sha256;
}

function runPublishCheckWithEvidence(
  publishCheck: { runPublishCheckCli(input: { argv: string[] }): string },
  fixture: PublishFixture,
): string {
  return publishCheck.runPublishCheckCli({
    argv: [
      "--bundle",
      fixture.bundleDir,
      "--signature",
      fixture.signaturePath,
      "--public-key",
      fixture.publicKeyPath,
      "--independent-review",
      fixture.reviewAttestationPath,
      "--independent-review-public-key",
      fixture.reviewKey.publicKeyPath,
      "--cross-platform-evidence",
      fixture.matrixAttestationPath,
      "--cross-platform-public-key",
      fixture.matrixKey.publicKeyPath,
    ],
  });
}
