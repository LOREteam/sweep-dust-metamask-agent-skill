import { spawnSync } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { buildReleaseBundle } from "../src/cli/releaseBundle.js";
import {
  runReleaseBundleSignatureVerifierCli,
  runReleaseBundleSignerCli,
  signReleaseBundle,
  verifyReleaseBundleSignature,
} from "../src/cli/releaseBundleSignature.js";
import { buildSkillPackage } from "../src/cli/skillPackage.js";
import { createBundleRoot } from "./helpers/releaseBundleFixture.js";
import { safeTestEnv } from "./helpers/safeTestEnv.js";

describe("release bundle detached signature", () => {
  it("prints help before reading a signing key or writing a signature", () => {
    const result = spawnSync(process.execPath, [
      "node_modules/tsx/dist/cli.mjs",
      "src/signReleaseBundle.ts",
      "--help",
      "--private-key",
      "C:\\definitely-missing\\release-private.pem",
    ], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: safeTestEnv(),
      timeout: 5_000,
    });

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Usage: npm.cmd run release:sign-bundle");
    expect(result.stdout).not.toContain("definitely-missing");
  });

  it("signs exact manifest bytes deterministically and verifies the full bundle", () => {
    const fixture = createFixture();
    const first = signReleaseBundle({
      bundleDir: fixture.bundleDir,
      signaturePath: fixture.signaturePath,
      privateKeyPem: fixture.privateKeyPem,
    });
    const firstArtifact = readFileSync(fixture.signaturePath, "utf8");
    const second = signReleaseBundle({
      bundleDir: fixture.bundleDir,
      signaturePath: fixture.signaturePath,
      privateKeyPem: fixture.privateKeyPem,
    });
    const verified = verifyReleaseBundleSignature({
      bundleDir: fixture.bundleDir,
      signaturePath: fixture.signaturePath,
      publicKeyPem: fixture.publicKeyPem,
    });

    expect(first).toMatchObject({ ok: true, created: true, alg: "ed25519" });
    expect(second).toEqual({ ...first, created: false });
    expect(readFileSync(fixture.signaturePath, "utf8")).toBe(firstArtifact);
    expect(verified).toEqual(expect.objectContaining({
      ok: true,
      alg: "ed25519",
      manifestSha256: first.manifestSha256,
      manifestByteLength: first.manifestByteLength,
      publicKeyFingerprint: first.publicKeyFingerprint,
    }));
    expect(JSON.parse(firstArtifact)).toEqual({
      schemaVersion: 1,
      alg: "ed25519",
      signedFile: "release-manifest.json",
      manifestSha256: first.manifestSha256,
      manifestByteLength: first.manifestByteLength,
      signature: expect.stringMatching(/^[A-Za-z0-9+/]{86}==$/),
    });
    expect(firstArtifact).not.toContain("signedAt");
  });

  it("rejects a changed bundle before accepting its old signature", () => {
    const fixture = createFixture();
    signReleaseBundle({
      bundleDir: fixture.bundleDir,
      signaturePath: fixture.signaturePath,
      privateKeyPem: fixture.privateKeyPem,
    });
    writeFileSync(join(fixture.bundleDir, "README.md"), "# Changed\n", "utf8");

    expect(() => verifyReleaseBundleSignature({
      bundleDir: fixture.bundleDir,
      signaturePath: fixture.signaturePath,
      publicKeyPem: fixture.publicKeyPem,
    })).toThrow("integrity verification failed");
  });

  it("rejects a changed manifest even when packaged file hashes still match", () => {
    const fixture = createFixture();
    signReleaseBundle({
      bundleDir: fixture.bundleDir,
      signaturePath: fixture.signaturePath,
      privateKeyPem: fixture.privateKeyPem,
    });
    const manifestPath = join(fixture.bundleDir, "release-manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { generatedAtUnixSeconds: number };
    manifest.generatedAtUnixSeconds += 1;
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

    expect(() => verifyReleaseBundleSignature({
      bundleDir: fixture.bundleDir,
      signaturePath: fixture.signaturePath,
      publicKeyPem: fixture.publicKeyPem,
    })).toThrow("integrity verification failed");
  });

  it("rejects a valid signature when the public key is different", () => {
    const fixture = createFixture();
    const otherKeys = pemKeyPair();
    signReleaseBundle({
      bundleDir: fixture.bundleDir,
      signaturePath: fixture.signaturePath,
      privateKeyPem: fixture.privateKeyPem,
    });

    expect(() => verifyReleaseBundleSignature({
      bundleDir: fixture.bundleDir,
      signaturePath: fixture.signaturePath,
      publicKeyPem: otherKeys.publicKeyPem,
    })).toThrow("signature verification failed");
  });

  it("rejects altered and non-canonical detached artifacts", () => {
    const fixture = createFixture();
    signReleaseBundle({
      bundleDir: fixture.bundleDir,
      signaturePath: fixture.signaturePath,
      privateKeyPem: fixture.privateKeyPem,
    });
    const artifact = JSON.parse(readFileSync(fixture.signaturePath, "utf8")) as Record<string, unknown>;
    artifact["signature"] = randomBytes(64).toString("base64");
    writeFileSync(fixture.signaturePath, JSON.stringify(artifact), "utf8");

    expect(() => verifyReleaseBundleSignature({
      bundleDir: fixture.bundleDir,
      signaturePath: fixture.signaturePath,
      publicKeyPem: fixture.publicKeyPem,
    })).toThrow("signature verification failed");

    artifact["unexpected"] = true;
    writeFileSync(fixture.signaturePath, JSON.stringify(artifact), "utf8");
    expect(() => verifyReleaseBundleSignature({
      bundleDir: fixture.bundleDir,
      signaturePath: fixture.signaturePath,
      publicKeyPem: fixture.publicKeyPem,
    })).toThrow("signature artifact is invalid");
  });

  it("rejects signature and private-key paths inside the release bundle", () => {
    const fixture = createFixture();
    const insideSignature = join(fixture.bundleDir, "release.sig.json");
    const insidePrivateKey = join(fixture.bundleDir, "release-private.pem");

    expect(() => signReleaseBundle({
      bundleDir: fixture.bundleDir,
      signaturePath: insideSignature,
      privateKeyPem: fixture.privateKeyPem,
    })).toThrow("stored outside the release bundle");

    writeFileSync(insidePrivateKey, fixture.privateKeyPem, "utf8");
    expect(() => runReleaseBundleSignerCli({
      argv: ["--bundle", fixture.bundleDir, "--private-key", insidePrivateKey],
      env: {},
    })).toThrow("private key must be stored outside");
  });

  it("prints only safe signing and verification metadata", () => {
    const fixture = createFixture();
    const privateKeyPath = join(fixture.rootDir, "release-private.pem");
    const publicKeyPath = join(fixture.rootDir, "release-public.pem");
    writeFileSync(privateKeyPath, fixture.privateKeyPem, "utf8");
    writeFileSync(publicKeyPath, fixture.publicKeyPem, "utf8");

    const signedOutput = runReleaseBundleSignerCli({
      argv: [
        "--bundle",
        fixture.bundleDir,
        "--private-key",
        privateKeyPath,
        "--signature",
        fixture.signaturePath,
      ],
      env: {},
    });
    const verifiedOutput = runReleaseBundleSignatureVerifierCli({
      argv: [
        "--bundle",
        fixture.bundleDir,
        "--public-key",
        publicKeyPath,
        "--signature",
        fixture.signaturePath,
      ],
      env: {},
    });

    expect(JSON.parse(signedOutput)).toEqual(expect.objectContaining({ ok: true, created: true }));
    expect(JSON.parse(verifiedOutput)).toEqual(expect.objectContaining({ ok: true, alg: "ed25519" }));
    for (const output of [signedOutput, verifiedOutput]) {
      expect(output).not.toContain(fixture.bundleDir);
      expect(output).not.toContain(fixture.signaturePath);
      expect(output).not.toContain(privateKeyPath);
      expect(output).not.toContain(publicKeyPath);
      expect(output).not.toContain("PRIVATE KEY");
      expect(output).not.toContain("PUBLIC KEY");
    }
  });

  it("signs and verifies a standalone Skill package (detached and with --root)", () => {
    const rootDir = createBundleRoot();
    writeFileSync(join(rootDir, "skills", "sweep-dust", "SKILL.md"), [
      "# Sweep Dust",
      "Guard Mode (`server-wallet` + `guard`) and Encrypted Local BYOK (`byok` + `mnemonicEncrypted: true`).",
      "An expired quote always requires a fresh Preview; prior consent never carries over.",
    ].join("\n"), "utf8");
    writeFileSync(join(rootDir, "skills", "sweep-dust", "references", "contract.md"), [
      "# Contract",
      "Guard Mode (`server-wallet` + `guard`) and Encrypted Local BYOK (`byok` + `mnemonicEncrypted: true`).",
      "Requires fresh exact consent. Prior consent never carries over.",
    ].join("\n"), "utf8");
    writeFileSync(join(rootDir, "skills", "sweep-dust", "workflows", "sweep.md"), [
      "# Workflow",
      "Guard Mode (`server-wallet` + `guard`) and Encrypted Local BYOK (`byok` + `mnemonicEncrypted: true`).",
      "Requires fresh exact consent. Prior approval or consent never carries over.",
    ].join("\n"), "utf8");
    const detachedOut = mkdtempSync(join(tmpdir(), "sweep-skill-sign-detached-"));
    const skillPkg = buildSkillPackage({
      rootDir,
      outputDir: detachedOut,
      generatedAtUnixSeconds: 555,
    });
    const keys = pemKeyPair();
    const sigPath = `${skillPkg.packagePath}.sig.json`;
    const privateKeyPath = join(rootDir, "skill-private.pem");
    const publicKeyPath = join(rootDir, "skill-public.pem");
    writeFileSync(privateKeyPath, keys.privateKeyPem, "utf8");
    writeFileSync(publicKeyPath, keys.publicKeyPem, "utf8");

    const signed = JSON.parse(runReleaseBundleSignerCli({
      argv: [
        "--bundle",
        skillPkg.packagePath,
        "--private-key",
        privateKeyPath,
        "--signature",
        sigPath,
        "--root",
        rootDir,
      ],
      env: {},
    })) as { ok: boolean; bundleFileCount: number };
    const verified = JSON.parse(runReleaseBundleSignatureVerifierCli({
      argv: [
        "--bundle",
        skillPkg.packagePath,
        "--public-key",
        publicKeyPath,
        "--signature",
        sigPath,
      ],
      env: {},
    })) as { ok: boolean; bundleFileCount: number };

    expect(signed).toMatchObject({ ok: true, bundleFileCount: 11 });
    expect(verified).toMatchObject({ ok: true, bundleFileCount: 11 });
  });

  it("rejects malformed or unknown flags in signature CLIs", () => {
    expect(() => runReleaseBundleSignerCli({
      argv: ["--root", "."],
      env: {},
    })).toThrow("requires --bundle <path>");
    expect(() => runReleaseBundleSignatureVerifierCli({
      argv: ["--bundle", "x", "--unknown", "y"],
      env: {},
    })).toThrow("accepts only unique");
  });
});

function createFixture(): {
  rootDir: string;
  bundleDir: string;
  signaturePath: string;
  privateKeyPem: string;
  publicKeyPem: string;
} {
  const rootDir = createBundleRoot();
  const bundle = buildReleaseBundle({
    rootDir,
    outputDir: join(rootDir, ".release"),
    generatedAtUnixSeconds: 777,
  });
  const keys = pemKeyPair();
  return {
    rootDir,
    bundleDir: bundle.packagePath,
    signaturePath: `${bundle.packagePath}.sig.json`,
    ...keys,
  };
}

function pemKeyPair(): { privateKeyPem: string; publicKeyPem: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
  };
}
