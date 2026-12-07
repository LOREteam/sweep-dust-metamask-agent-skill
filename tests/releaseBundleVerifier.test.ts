import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { buildReleaseBundle } from "../src/cli/releaseBundle.js";
import { runReleaseBundleVerifyCli, verifyReleaseBundle } from "../src/cli/releaseBundleVerifier.js";
import { createBundleRoot, updateOuterManifestFile } from "./helpers/releaseBundleFixture.js";

describe("release bundle verifier", () => {
  it("accepts a clean bundle whose files match release-manifest.json", () => {
    const rootDir = createBundleRoot();
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 777,
    });

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.ok).toBe(true);
    expect(report.bundleDir).toBe(bundle.packagePath);
    expect(report.fileCount).toBe(bundle.fileCount);
    expect(report.checks.every((check) => check.status === "pass")).toBe(true);
    expect(JSON.parse(readFileSync(bundle.manifestPath, "utf8"))).toMatchObject({
      executionMode: "guard-mode-consent-bound",
      requiresExternalAgentWalletAuthority: true,
    });
  });

  it.each([
    {
      label: "an omitted execution mode",
      mutate: (manifest: Record<string, unknown>) => delete manifest["executionMode"],
    },
    {
      label: "an executable execution mode",
      mutate: (manifest: Record<string, unknown>) => { manifest["executionMode"] = "executable"; },
    },
    {
      label: "an omitted external-authority requirement",
      mutate: (manifest: Record<string, unknown>) => delete manifest["requiresExternalAgentWalletAuthority"],
    },
    {
      label: "a disabled external-authority requirement",
      mutate: (manifest: Record<string, unknown>) => { manifest["requiresExternalAgentWalletAuthority"] = false; },
    },
  ])("rejects a bundle manifest with $label", ({ mutate }) => {
    const rootDir = createBundleRoot();
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 778,
    });
    const manifest = JSON.parse(readFileSync(bundle.manifestPath, "utf8")) as Record<string, unknown>;
    mutate(manifest);
    writeFileSync(bundle.manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual({
      id: "bundle-manifest-present",
      status: "fail",
      message: "release-manifest.json is missing or invalid.",
    });
  });

  it("rejects a release bundle containing a removed comparison-provider runtime module", () => {
    const rootDir = createBundleRoot();
    const staleRuntimePath = "dist/src/quotes/externalQuoteProviders.js";
    const staleRuntimeFile = join(rootDir, ...staleRuntimePath.split("/"));
    mkdirSync(join(rootDir, "dist", "src", "quotes"), { recursive: true });
    writeFileSync(staleRuntimeFile, "export {};\n", "utf8");
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 773,
    });

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "bundle-forbidden-manifest-paths",
      status: "fail",
    }));
  });

  it("rejects a lock-mismatched SBOM even when its outer manifest hash is updated", () => {
    const rootDir = createBundleRoot();
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 774,
    });
    const sbomPath = join(bundle.packagePath, "sbom.cdx.json");
    writeFileSync(sbomPath, "{}\n", "utf8");
    updateOuterManifestFile(bundle.packagePath, "sbom.cdx.json");

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "bundle-release-sbom",
      status: "fail",
    }));
  });

  it("rejects duplicate outer manifest paths", () => {
    const rootDir = createBundleRoot();
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 776,
    });
    const manifestPath = join(bundle.packagePath, "release-manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { files: unknown[] };
    manifest.files.push(manifest.files[0]);
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "bundle-manifest-paths-unique",
      status: "fail",
    }));
  });

  it("rejects malformed manifest byte lengths before reading bundle files", () => {
    const rootDir = createBundleRoot();
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 775,
    });
    const manifestPath = join(bundle.packagePath, "release-manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { files: Array<{ byteLength: number }> };
    manifest.files[0]!.byteLength = Number.MAX_SAFE_INTEGER;
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "bundle-manifest-present",
      status: "fail",
    }));
  });

  it("rejects a changed skill runtime even when the outer release manifest is updated", () => {
    const rootDir = createBundleRoot();
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 788,
    });
    const runtimePath = "skills/sweep-dust/runtime/sweep-dust-runtime.mjs";
    writeFileSync(join(bundle.packagePath, runtimePath), "export const changed = true;\n", "utf8");
    updateOuterManifestFile(bundle.packagePath, runtimePath);

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.ok).toBe(false);
    expect(report.checks.find((check) => check.id === "skill-runtime-inner-manifest")).toEqual({
      id: "skill-runtime-inner-manifest",
      status: "fail",
      message: "Bundled skill runtime integrity failed: byte length mismatch: runtime/sweep-dust-runtime.mjs; hash mismatch: runtime/sweep-dust-runtime.mjs",
    });
  });

  it.each(["RelayQuoteProvider", "src/quotes/externalQuoteProviders.ts"])(
    "rejects operator-only provider marker %s even when both runtime manifests are updated",
    (marker) => {
    const rootDir = createBundleRoot();
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 791,
    });
    const runtimePath = "skills/sweep-dust/runtime/sweep-dust-runtime.mjs";
    writeFileSync(join(bundle.packagePath, runtimePath), `export const marker = '${marker}';\n`, "utf8");
    updateInnerRuntimeManifestFile(bundle.packagePath, "runtime/sweep-dust-runtime.mjs");
    updateOuterManifestFile(bundle.packagePath, runtimePath);
    updateOuterManifestFile(bundle.packagePath, "skills/sweep-dust/runtime/runtime-manifest.json");

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual({
      id: "skill-runtime-boundaries",
      status: "fail",
      message: "Bundled skill runtime differs from the reviewed local runtime artifact.",
    });
    },
  );

  it("rejects marker-free runtime changes even when both manifests are updated", () => {
    const rootDir = createBundleRoot();
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 794,
    });
    const runtimePath = "skills/sweep-dust/runtime/sweep-dust-runtime.mjs";
    writeFileSync(join(bundle.packagePath, runtimePath), "export const changedBehavior = () => true;\n", "utf8");
    updateInnerRuntimeManifestFile(bundle.packagePath, "runtime/sweep-dust-runtime.mjs");
    updateOuterManifestFile(bundle.packagePath, runtimePath);
    updateOuterManifestFile(bundle.packagePath, "skills/sweep-dust/runtime/runtime-manifest.json");

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath, reviewedRootDir: rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual({
      id: "skill-runtime-boundaries",
      status: "fail",
      message: "Bundled skill runtime differs from the reviewed local runtime artifact.",
    });
  });

  it("verifies a detached bundle outside the repository tree without --root and checks token-registry files when --root is supplied", () => {
    const rootDir = createBundleRoot();
    const detachedOutDir = mkdtempSync(join(tmpdir(), "sweep-detached-bundle-"));
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: detachedOutDir,
      generatedAtUnixSeconds: 796,
    });

    expect(verifyReleaseBundle({ bundleDir: bundle.packagePath }).ok).toBe(true);
    expect(verifyReleaseBundle({ bundleDir: bundle.packagePath, reviewedRootDir: rootDir }).ok).toBe(true);

    const otherRoot = createBundleRoot();
    writeFileSync(
      join(otherRoot, "skills", "sweep-dust", "config", "token-registry.json"),
      "[]\n",
      "utf8",
    );
    const mismatchedRootReport = verifyReleaseBundle({
      bundleDir: bundle.packagePath,
      reviewedRootDir: otherRoot,
    });
    expect(mismatchedRootReport.ok).toBe(false);
    expect(mismatchedRootReport.checks).toContainEqual({
      id: "skill-runtime-boundaries",
      status: "fail",
      message: "Bundled skill runtime differs from the reviewed local runtime artifact.",
    });
  });

  it("rejects a self-signed registry with an unpinned Ed25519 key even when detached", () => {
    const rootDir = createBundleRoot();
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 797,
    });
    const registry = Buffer.from("[]\n", "utf8");
    const rogueKeys = generateKeyPairSync("ed25519");
    writeFileSync(join(bundle.packagePath, "skills", "sweep-dust", "config", "token-registry.json"), registry);
    writeFileSync(
      join(bundle.packagePath, "skills", "sweep-dust", "config", "token-registry.json.sig.json"),
      JSON.stringify({
        alg: "ed25519",
        registrySha256: createHash("sha256").update(registry).digest("hex"),
        registryByteLength: registry.byteLength,
        signedAtUnixSeconds: 1_700_000_000,
        signature: sign(null, registry, rogueKeys.privateKey).toString("base64"),
      }),
      "utf8",
    );
    writeFileSync(
      join(bundle.packagePath, "skills", "sweep-dust", "config", "token-registry-public.pem"),
      rogueKeys.publicKey.export({ type: "spki", format: "pem" }),
    );
    updateInnerRuntimeManifestFile(bundle.packagePath, "config/token-registry.json");
    updateInnerRuntimeManifestFile(bundle.packagePath, "config/token-registry.json.sig.json");
    updateInnerRuntimeManifestFile(bundle.packagePath, "config/token-registry-public.pem");
    updateOuterManifestFile(bundle.packagePath, "skills/sweep-dust/config/token-registry.json");
    updateOuterManifestFile(bundle.packagePath, "skills/sweep-dust/config/token-registry.json.sig.json");
    updateOuterManifestFile(bundle.packagePath, "skills/sweep-dust/config/token-registry-public.pem");
    updateOuterManifestFile(bundle.packagePath, "skills/sweep-dust/runtime/runtime-manifest.json");

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual({
      id: "skill-registry-signature",
      status: "fail",
      message: "Bundled token registry, signature, or shipped Ed25519 public key is invalid.",
    });
  });

  it("enforces strict --flag parsing in the bundle verify CLI", () => {
    expect(() => runReleaseBundleVerifyCli({ argv: ["--root", "."] }))
      .toThrow("requires --bundle <path>");
    expect(() => runReleaseBundleVerifyCli({ argv: ["positional-path"] }))
      .toThrow("requires --bundle <path> and optional --root <path>");
    expect(() => runReleaseBundleVerifyCli({ argv: ["--bundle", "--root"] }))
      .toThrow("accepts only unique --bundle <path> and --root <path>");
  });

  it("rejects permissions that enable third-party execution even when the outer manifest is updated", () => {
    const rootDir = createBundleRoot();
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 789,
    });
    const permissionsPath = "skills/sweep-dust/permissions.json";
    const permissions = JSON.parse(readFileSync(join(bundle.packagePath, permissionsPath), "utf8")) as {
      network: { thirdPartyExecution: boolean };
    };
    permissions.network.thirdPartyExecution = true;
    writeFileSync(join(bundle.packagePath, permissionsPath), JSON.stringify(permissions, null, 2), "utf8");
    updateOuterManifestFile(bundle.packagePath, permissionsPath);

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual({
      id: "skill-runtime-permissions",
      status: "fail",
      message: "Bundled skill permissions are missing, invalid, or weaken the reviewed execution boundary.",
    });
  });

  it("rejects broadened Skill filesystem or Agent Wallet permissions", () => {
    const rootDir = createBundleRoot();
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 792,
    });
    const permissionsPath = "skills/sweep-dust/permissions.json";
    const permissions = JSON.parse(readFileSync(join(bundle.packagePath, permissionsPath), "utf8")) as {
      filesystem: { write: string[] };
      network: { metamaskAgentWallet: string[] };
    };
    permissions.filesystem.write.push("user-home:**");
    permissions.network.metamaskAgentWallet.push("raw-sign");
    writeFileSync(join(bundle.packagePath, permissionsPath), JSON.stringify(permissions, null, 2), "utf8");
    updateOuterManifestFile(bundle.packagePath, permissionsPath);

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual({
      id: "skill-runtime-permissions",
      status: "fail",
      message: "Bundled skill permissions are missing, invalid, or weaken the reviewed execution boundary.",
    });
  });

  it("rejects Skill permissions that omit ordinary-user internal binding redactions", () => {
    const rootDir = createBundleRoot();
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 795,
    });
    const permissionsPath = "skills/sweep-dust/permissions.json";
    const permissions = JSON.parse(readFileSync(join(bundle.packagePath, permissionsPath), "utf8")) as {
      publicOutputProhibitions: string[];
    };
    permissions.publicOutputProhibitions = permissions.publicOutputProhibitions.filter(
      (entry) => entry !== "preview-hash",
    );
    writeFileSync(join(bundle.packagePath, permissionsPath), JSON.stringify(permissions, null, 2), "utf8");
    updateOuterManifestFile(bundle.packagePath, permissionsPath);

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual({
      id: "skill-runtime-permissions",
      status: "fail",
      message: "Bundled skill permissions are missing, invalid, or weaken the reviewed execution boundary.",
    });
  });

  it("rejects a changed Skill launcher even when the outer manifest is updated", () => {
    const rootDir = createBundleRoot();
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 793,
    });
    const launcherPath = "skills/sweep-dust/scripts/sweep-dust.mjs";
    writeFileSync(join(bundle.packagePath, launcherPath), "await import('./operator-runtime.mjs');\n", "utf8");
    updateOuterManifestFile(bundle.packagePath, launcherPath);

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual({
      id: "skill-runtime-launcher",
      status: "fail",
      message: "Bundled Skill launcher is missing or differs from the reviewed local runtime-only entrypoint.",
    });
  });

  it("rejects a shipped public key that does not verify the bundled registry", () => {
    const rootDir = createBundleRoot();
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 790,
    });
    const publicKeyPath = "skills/sweep-dust/config/token-registry-public.pem";
    const wrongKey = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" });
    writeFileSync(join(bundle.packagePath, publicKeyPath), wrongKey);
    updateInnerRuntimeManifestFile(bundle.packagePath, "config/token-registry-public.pem");
    updateOuterManifestFile(bundle.packagePath, publicKeyPath);
    updateOuterManifestFile(bundle.packagePath, "skills/sweep-dust/runtime/runtime-manifest.json");

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual({
      id: "skill-registry-signature",
      status: "fail",
      message: "Bundled token registry, signature, or shipped Ed25519 public key is invalid.",
    });
  });

  it("rejects a bundle containing an extra forbidden file", () => {
    const rootDir = createBundleRoot();
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 778,
    });
    writeFileSync(join(bundle.packagePath, ".env"), "MM_CLI_PATH=C:\\secret\\mm.cmd\n", "utf8");

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual({
      id: "bundle-forbidden-extra-paths",
      status: "fail",
      message: "Release bundle contains forbidden extra paths: .env",
    });
  });

  it("rejects a bundle containing a nested environment suffix file", () => {
    const rootDir = createBundleRoot();
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 778,
    });
    mkdirSync(join(bundle.packagePath, "config"), { recursive: true });
    writeFileSync(join(bundle.packagePath, "config", ".env.production"), "MM_CLI_PATH=C:\\secret\\mm.cmd\n", "utf8");

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual({
      id: "bundle-forbidden-extra-paths",
      status: "fail",
      message: "Release bundle contains forbidden extra paths: config/.env.production",
    });
  });

  it("rejects an isolated BYOK wallet profile from a release bundle", () => {
    const rootDir = createBundleRoot();
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 778,
    });
    mkdirSync(join(bundle.packagePath, ".mm-home-byok"), { recursive: true });
    writeFileSync(join(bundle.packagePath, ".mm-home-byok", "profile-marker"), "encrypted-profile\n", "utf8");

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual({
      id: "bundle-forbidden-extra-paths",
      status: "fail",
      message: "Release bundle contains forbidden extra paths: .mm-home-byok/profile-marker",
    });
  });

  it("rejects a bundle containing an editor lock artifact", () => {
    const rootDir = createBundleRoot();
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 779,
    });
    mkdirSync(join(bundle.packagePath, "docs"));
    writeFileSync(join(bundle.packagePath, "docs", "~$security.md"), "lock\n", "utf8");

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual({
      id: "bundle-forbidden-extra-paths",
      status: "fail",
      message: "Release bundle contains forbidden extra paths: docs/~$security.md",
    });
  });

  it("rejects a bundle containing internal agent progress", () => {
    const rootDir = createBundleRoot();
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 780,
    });
    mkdirSync(join(bundle.packagePath, "docs"));
    writeFileSync(join(bundle.packagePath, "docs", "agent-progress.md"), "# Internal progress\n", "utf8");

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual({
      id: "bundle-forbidden-extra-paths",
      status: "fail",
      message: "Release bundle contains forbidden extra paths: docs/agent-progress.md",
    });
  });
  it("rejects a bundle whose manifest lists a forbidden file", () => {
    const rootDir = createBundleRoot();
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 785,
    });
    const envBytes = Buffer.from("MM_CLI_PATH=C:\\secret\\mm.cmd\n", "utf8");
    writeFileSync(join(bundle.packagePath, ".env"), envBytes);
    const manifestPath = join(bundle.packagePath, "release-manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      files: Array<{ path: string; byteLength: number; sha256: string }>;
    };
    manifest.files.push({
      path: ".env",
      byteLength: envBytes.byteLength,
      sha256: createHash("sha256").update(envBytes).digest("hex"),
    });
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual({
      id: "bundle-forbidden-manifest-paths",
      status: "fail",
      message: "Release manifest lists forbidden paths: .env",
    });
  });

  it("accepts compiled dist files when they are listed in the release manifest", () => {
    const rootDir = createBundleRoot();
    mkdirSync(join(rootDir, "dist", "src"), { recursive: true });
    writeFileSync(join(rootDir, "dist", "src", "server.js"), "export {};\n", "utf8");
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 780,
    });

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(bundle.files).toContain("dist/src/server.js");
    expect(report.ok).toBe(true);
  });

  it("rejects compiled test output even when it is listed in the release manifest", () => {
    const rootDir = createBundleRoot();
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 786,
    });
    const testBytes = Buffer.from("export {};\n", "utf8");
    mkdirSync(join(bundle.packagePath, "dist", "tests"), { recursive: true });
    writeFileSync(join(bundle.packagePath, "dist", "tests", "index.test.js"), testBytes);
    const manifestPath = join(bundle.packagePath, "release-manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      files: Array<{ path: string; byteLength: number; sha256: string }>;
    };
    manifest.files.push({
      path: "dist/tests/index.test.js",
      byteLength: testBytes.byteLength,
      sha256: createHash("sha256").update(testBytes).digest("hex"),
    });
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual({
      id: "bundle-forbidden-manifest-paths",
      status: "fail",
      message: "Release manifest lists forbidden paths: dist/tests/index.test.js",
    });
  });

  it("rejects a bundle when compiled runtime imports a missing relative file", () => {
    const rootDir = createBundleRoot();
    writeFileSync(join(rootDir, "dist", "src", "server.js"), "import \"./missing.js\";\n", "utf8");
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 781,
    });

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual({
      id: "bundle-runtime-relative-imports",
      status: "fail",
      message: "Compiled runtime files import missing bundle files: dist/src/server.js -> dist/src/missing.js",
    });
  });

  it("rejects a bundle when a packaged file no longer matches its manifest hash", () => {
    const rootDir = createBundleRoot();
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 779,
    });
    writeFileSync(join(bundle.packagePath, "README.md"), "# Tampered\n", "utf8");

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual({
      id: "bundle-file-hashes",
      status: "fail",
      message: "Release bundle files with mismatched hashes: README.md",
    });
  });

  it("rejects a bundle whose public text files contain credential-like material", () => {
    const rootDir = createBundleRoot({
      readme: [
        "# Sweep",
        "This must not ship:",
        "-----BEGIN PRIVATE KEY-----",
      ].join("\n"),
    });
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 782,
    });

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual({
      id: "bundle-public-text-no-credential-material",
      status: "fail",
      message: "Release bundle public text files contain credential-like material: README.md",
    });
  });

  it("rejects a bundle whose public text files contain webhook secrets", () => {
    const rootDir = createBundleRoot({
      readme: [
        "# Sweep",
        "Webhook example that must not ship:",
        "whsec_1234567890abcdef1234567890abcdef",
      ].join("\n"),
    });
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 783,
    });

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual({
      id: "bundle-public-text-no-credential-material",
      status: "fail",
      message: "Release bundle public text files contain credential-like material: README.md",
    });
  });

  it("rejects a bundle whose public text files contain local Preview session handles", () => {
    const rootDir = createBundleRoot({
      readme: [
        "# Sweep",
        "Local Preview handle that must not ship:",
        "preview_abcdefghijklmnopqrstuvwxyzABCDEFGH1234567890",
      ].join("\n"),
    });
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 788,
    });

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual({
      id: "bundle-public-text-no-credential-material",
      status: "fail",
      message: "Release bundle public text files contain credential-like material: README.md",
    });
  });

  it("rejects a bundle whose public text files contain JWT-like tokens", () => {
    const rootDir = createBundleRoot({
      readme: [
        "# Sweep",
        "JWT example that must not ship:",
        "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzd2VlcCJ9.signature123456",
      ].join("\n"),
    });
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 784,
    });

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual({
      id: "bundle-public-text-no-credential-material",
      status: "fail",
      message: "Release bundle public text files contain credential-like material: README.md",
    });
  });

  it("rejects structurally valid JWT-like tokens with a non-JSON payload", () => {
    const rootDir = createBundleRoot({
      readme: [
        "# Sweep",
        "Signed compact token that must not ship:",
        "eyJhbGciOiJIUzI1NiJ9.nonjsonpayload.signature123456",
      ].join("\n"),
    });
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 787,
    });

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.checks).toContainEqual({
      id: "bundle-public-text-no-credential-material",
      status: "fail",
      message: "Release bundle public text files contain credential-like material: README.md",
    });
  });

  it("does not treat compiled dotted identifiers as JWT material", () => {
    const rootDir = createBundleRoot({
      readme: [
        "# Sweep",
        "Compiled source example:",
        "permission.maxAmountRaw.toString()",
      ].join("\n"),
    });
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 786,
    });

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.checks).toContainEqual({
      id: "bundle-public-text-no-credential-material",
      status: "pass",
      message: "Release bundle public text files contain no credential-like material.",
    });
  });

  it("rejects credential material in compiled runtime text", () => {
    const rootDir = createBundleRoot();
    const bundle = buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 785,
    });
    writeFileSync(
      join(bundle.packagePath, "dist", "src", "index.js"),
      `export const leaked = "${["s", "k", "_live_", "ABCDEFGHIJKLMNOPQRST"].join("")}";\n`,
      "utf8",
    );
    updateOuterManifestFile(bundle.packagePath, "dist/src/index.js");

    const report = verifyReleaseBundle({ bundleDir: bundle.packagePath });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual({
      id: "bundle-public-text-no-credential-material",
      status: "fail",
      message: "Release bundle public text files contain credential-like material: dist/src/index.js",
    });
  });
});

function updateInnerRuntimeManifestFile(bundleDir: string, relativePath: string): void {
  const manifestPath = join(bundleDir, "skills", "sweep-dust", "runtime", "runtime-manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    files: Array<{ path: string; byteLength: number; sha256: string }>;
  };
  const entry = manifest.files.find((file) => file.path === relativePath);
  if (!entry) {
    throw new Error(`Missing inner runtime manifest entry: ${relativePath}`);
  }
  const bytes = readFileSync(join(bundleDir, "skills", "sweep-dust", ...relativePath.split("/")));
  entry.byteLength = bytes.byteLength;
  entry.sha256 = createHash("sha256").update(bytes).digest("hex");
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
}
