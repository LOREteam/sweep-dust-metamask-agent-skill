import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { apiContract } from "../src/server/apiContract.js";
import { REVIEWED_AGENT_WALLET_CLI_VERSION } from "../src/config/agentWalletCliContract.js";
import {
  agentWalletExecutionAuthorityGate,
  agentWalletCliDocumentationContractGate,
  agentWalletCliVersionContractGate,
  byokExecutionContractGate,
  buildReleaseReadinessReport,
  metamaskExtensionIntentContractGate,
  productionChainSurfaceGate,
} from "../src/cli/releaseReadiness.js";
import {
  writeLiveCanaryEvidence,
  type LiveCanaryEvidenceWriteInput,
} from "../src/cli/liveCanaryEvidence.js";

describe("buildReleaseReadinessReport", () => {
  it("keeps production release red without fresh terminal canary artifacts", () => {
    const report = buildReleaseReadinessReport({
      packageJsonPath: "package.json",
      docsDir: "docs",
    });

    expect(report).toMatchObject({
      ok: false,
      gates: expect.arrayContaining([
        expect.objectContaining({ id: "script-build", status: "pass" }),
        expect.objectContaining({ id: "script-test", status: "pass" }),
        expect.objectContaining({ id: "script-setup-windows", status: "pass" }),
        expect.objectContaining({ id: "script-setup-portable", status: "pass" }),
        expect.objectContaining({ id: "script-doctor", status: "pass" }),
        expect.objectContaining({ id: "script-env-diagnose", status: "pass" }),
        expect.objectContaining({ id: "script-e2e-local", status: "pass" }),
        expect.objectContaining({ id: "script-e2e-live-readonly", status: "pass" }),
        expect.objectContaining({ id: "script-e2e-live-execute", status: "pass" }),
        expect.objectContaining({ id: "script-registry-sign", status: "pass" }),
        expect.objectContaining({ id: "script-registry-verify", status: "pass" }),
        expect.objectContaining({ id: "script-curation-status", status: "pass" }),
        expect.objectContaining({ id: "script-curation-provider-evidence", status: "pass" }),
        expect.objectContaining({ id: "script-curation-positive-evidence", status: "pass" }),
        expect.objectContaining({ id: "script-storage-migrate", status: "pass" }),
        expect.objectContaining({ id: "script-chains-audit", status: "pass" }),
        expect.objectContaining({ id: "script-ci-verify-portable-release", status: "pass" }),
        expect.objectContaining({ id: "script-security-audit-local", status: "pass" }),
        expect.objectContaining({ id: "script-release-manifest", status: "pass" }),
        expect.objectContaining({ id: "script-release-bundle", status: "pass" }),
        expect.objectContaining({ id: "script-release-verify-bundle", status: "pass" }),
        expect.objectContaining({ id: "script-release-sign-bundle", status: "pass" }),
        expect.objectContaining({ id: "script-release-verify-signature", status: "pass" }),
        expect.objectContaining({ id: "script-skill-package", status: "pass" }),
        expect.objectContaining({ id: "script-skill-verify-package", status: "pass" }),
        expect.objectContaining({ id: "skill-package-source-allowlist", status: "pass" }),
        expect.objectContaining({ id: "agent-wallet-execution-authority", status: "fail" }),
        expect.objectContaining({ id: "agent-wallet-cli-version-contract", status: "pass" }),
        expect.objectContaining({ id: "agent-wallet-cli-documentation-contract", status: "pass" }),
        expect.objectContaining({ id: "script-start-prod", status: "pass" }),
        expect.objectContaining({ id: "script-start-cli-prod", status: "pass" }),
        expect.objectContaining({ id: "script-doctor-prod", status: "pass" }),
        expect.objectContaining({ id: "token-registry-curation", status: "pass" }),
        expect.objectContaining({ id: "token-registry-detached-signature-metadata", status: "pass" }),
        expect.objectContaining({ id: "token-registry-detached-signature-verification", status: "pass" }),
        expect.objectContaining({ id: "doc-security-threat-model", status: "pass" }),
        expect.objectContaining({ id: "doc-security-review-checklist", status: "pass" }),
        expect.objectContaining({ id: "doc-security-review-report", status: "pass" }),
        expect.objectContaining({ id: "doc-demo-consensys", status: "pass" }),
        expect.objectContaining({ id: "doc-demo-script", status: "pass" }),
        expect.objectContaining({ id: "doc-controlled-canary-checklist", status: "pass" }),
        expect.objectContaining({ id: "doc-external-security-review", status: "pass" }),
        expect.objectContaining({ id: "doc-windows-runbook", status: "pass" }),
        expect.objectContaining({ id: "doc-api-contract", status: "pass" }),
        expect.objectContaining({ id: "doc-token-registry-governance", status: "pass" }),
        expect.objectContaining({ id: "doc-external-provider-execution-validation", status: "pass" }),
        expect.objectContaining({ id: "doc-skill-package-lifecycle", status: "pass" }),
        expect.objectContaining({ id: "doc-service-fee-design", status: "pass" }),
        expect.objectContaining({ id: "doc-decision-index", status: "pass" }),
        expect.objectContaining({ id: "doc-service-fee-activation-boundary", status: "pass" }),
        expect.objectContaining({ id: "production-chain-surface", status: "pass" }),
        expect.objectContaining({ id: "byok-execution-contract", status: "pass" }),
        expect.objectContaining({ id: "real-live-swaps", status: "fail" }),
        expect.objectContaining({ id: "independent-security-scan", status: "requires-evidence" }),
        expect.objectContaining({ id: "cross-platform-runtime-evidence", status: "requires-evidence" }),
      ]),
    });
  });

  it("passes the real-live-swaps gate with two fresh source-bound terminal canaries", () => {
    const rootDir = createReleaseRoot(completeScripts());
    const nowUnixSeconds = 1_800_000_000;
    writeLiveCanaryEvidence({
      rootDir,
      evidence: releaseCanaryEvidence("per-chain-native", nowUnixSeconds),
    });
    writeLiveCanaryEvidence({
      rootDir,
      evidence: releaseCanaryEvidence("single-destination", nowUnixSeconds + 1),
    });

    const report = buildReleaseReadinessReport({
      packageJsonPath: join(rootDir, "package.json"),
      docsDir: join(rootDir, "docs"),
      rootDir,
      nowUnixSeconds: nowUnixSeconds + 2,
    });

    expect(report.gates).toContainEqual(expect.objectContaining({
      id: "real-live-swaps",
      status: "pass",
    }));
    expect(report.ok).toBe(false);
    expect(report.gates).toContainEqual({
      id: "agent-wallet-execution-authority",
      status: "fail",
      message: "MetaMask Agent Wallet swap execution is disabled until an independently signed full-package manifest is verified.",
    });
  });

  it("fails the execution authority gate without exposing runtime provenance", () => {
    const gate = agentWalletExecutionAuthorityGate();

    expect(gate).toEqual({
      id: "agent-wallet-execution-authority",
      status: "fail",
      message: "MetaMask Agent Wallet swap execution is disabled until an independently signed full-package manifest is verified.",
    });
    expect(JSON.stringify(gate)).not.toMatch(/path|sha256|token|secret/iu);
  });

  it("keeps structural CI green without weakening the default production gate", () => {
    const rootDir = createReleaseRoot(completeScripts());
    const structural = buildReleaseReadinessReport({
      packageJsonPath: join(rootDir, "package.json"),
      docsDir: join(rootDir, "docs"),
      rootDir,
      requireLiveCanaryEvidence: false,
    });
    const production = buildReleaseReadinessReport({
      packageJsonPath: join(rootDir, "package.json"),
      docsDir: join(rootDir, "docs"),
      rootDir,
    });

    expect(structural.gates).toContainEqual(expect.objectContaining({
      id: "real-live-swaps",
      status: "requires-evidence",
    }));
    expect(structural.gates).toContainEqual({
      id: "agent-wallet-execution-authority",
      status: "requires-evidence",
      message: "Structural verification excludes Agent Wallet execution authority; production release:check still requires an independently signed complete Agent Wallet bundle manifest.",
    });
    const structuralExecutionEvidence = structural.gates.filter((gate) =>
      gate.id === "agent-wallet-execution-authority" || gate.id === "real-live-swaps"
    );
    expect(structuralExecutionEvidence.every((gate) => gate.status !== "fail")).toBe(true);
    expect(production.gates).toContainEqual(expect.objectContaining({
      id: "real-live-swaps",
      status: "fail",
    }));
    expect(production.gates).toContainEqual({
      id: "agent-wallet-execution-authority",
      status: "fail",
      message: "MetaMask Agent Wallet swap execution is disabled until an independently signed full-package manifest is verified.",
    });
    expect(production.ok).toBe(false);
  });

  it("fails the production chain surface gate when README or API drift from the allowlist", () => {
    const rootDir = mkdtempSync(join(tmpdir(), "sweep-dust-production-chains-"));
    writeFileSync(join(rootDir, "README.md"), "Supported production mainnet chain ids: `1`.", "utf8");

    expect(productionChainSurfaceGate(rootDir)).toEqual(
      expect.objectContaining({
        id: "production-chain-surface",
        status: "fail",
      }),
    );

    writeFileSync(
      join(rootDir, "README.md"),
      "Supported production mainnet chain ids: `1`, `137`, `56`, `43114`, `10`, `42220`, `42161`, `8453`, `59144`.",
      "utf8",
    );
    const malformedContract = {
      ...apiContract,
      supportedProductionChainIds: [1],
    } as unknown as typeof apiContract;

    expect(productionChainSurfaceGate(rootDir, malformedContract)).toEqual(
      expect.objectContaining({
        id: "production-chain-surface",
        status: "fail",
      }),
    );
  });

  it("fails when Skill metadata drifts from the reviewed Agent Wallet CLI version", () => {
    const rootDir = mkdtempSync(join(tmpdir(), "sweep-dust-cli-version-contract-"));
    mkdirSync(join(rootDir, "skills", "sweep-dust"), { recursive: true });
    writeFileSync(
      join(rootDir, "skills", "sweep-dust", "SKILL.md"),
      "---\nmetadata:\n  cliVersion: \"5.1.1\"\n---\n",
      "utf8",
    );

    expect(agentWalletCliVersionContractGate(rootDir)).toEqual(
      expect.objectContaining({
        id: "agent-wallet-cli-version-contract",
        status: "fail",
      }),
    );
  });

  it("fails when active installation guidance drifts to the retired v5 contract", () => {
    const rootDir = createReleaseRoot(completeScripts());
    writeFileSync(
      join(rootDir, "docs", "windows-install-runbook.md"),
      "The reviewed runtime is MetaMask Agent Wallet CLI `5.4.0`.\n",
      "utf8",
    );

    expect(agentWalletCliDocumentationContractGate(join(rootDir, "docs"))).toEqual(
      expect.objectContaining({
        id: "agent-wallet-cli-documentation-contract",
        status: "fail",
      }),
    );
  });

  it("fails when active security guidance regresses to a retired v5 contract", () => {
    const rootDir = createReleaseRoot(completeScripts());
    writeFileSync(
      join(rootDir, "docs", "security-review-checklist.md"),
      "Agent Wallet v5 execution remains reviewed.\n",
      "utf8",
    );

    expect(agentWalletCliDocumentationContractGate(join(rootDir, "docs"))).toEqual(
      expect.objectContaining({
        id: "agent-wallet-cli-documentation-contract",
        status: "fail",
      }),
    );
  });
  it("fails readiness when the MetaMask Extension intent contract is missing", () => {
    const malformedContract = {
      ...apiContract,
      schemas: {
        ...apiContract.schemas,
        metamaskExtensionDustSweepIntent: undefined,
      },
    } as unknown as typeof apiContract;

    expect(metamaskExtensionIntentContractGate(malformedContract)).toEqual(
      expect.objectContaining({
        id: "metamask-extension-intent-contract",
        status: "fail",
        message: expect.stringContaining("metamaskExtensionDustSweepIntent"),
      }),
    );
  });

  it("fails readiness when the BYOK status contract omits runtime unlock visibility", () => {
    const malformedContract = {
      ...apiContract,
      schemas: {
        ...apiContract.schemas,
        agentWalletStatusResponse: {
          ...apiContract.schemas.agentWalletStatusResponse,
          properties: {
            ...apiContract.schemas.agentWalletStatusResponse.properties,
            runtimeUnlockConfigured: undefined,
          },
        },
      },
    } as unknown as typeof apiContract;

    expect(byokExecutionContractGate(malformedContract)).toEqual(
      expect.objectContaining({
        id: "byok-execution-contract",
        status: "fail",
        message: expect.stringContaining("BYOK fields"),
      }),
    );
  });

  it("fails readiness when the MetaMask Extension intent omits skipped diagnostic binding", () => {
    const malformedContract = {
      ...apiContract,
      schemas: {
        ...apiContract.schemas,
        metamaskExtensionDustSweepIntent: {
          ...apiContract.schemas.metamaskExtensionDustSweepIntent,
          required: apiContract.schemas.metamaskExtensionDustSweepIntent.required.filter((field) =>
            field !== "skippedDiagnosticCodes"
          ),
          properties: {
            ...apiContract.schemas.metamaskExtensionDustSweepIntent.properties,
            skippedDiagnosticCodes: undefined,
          },
        },
      },
    } as unknown as typeof apiContract;

    expect(metamaskExtensionIntentContractGate(malformedContract)).toEqual(
      expect.objectContaining({
        id: "metamask-extension-intent-contract",
        status: "fail",
        message: expect.stringContaining("required fields"),
      }),
    );
  });

  it("fails readiness when the MetaMask Extension intent omits native quote binding", () => {
    const malformedContract = {
      ...apiContract,
      schemas: {
        ...apiContract.schemas,
        metamaskExtensionDustSweepIntent: {
          ...apiContract.schemas.metamaskExtensionDustSweepIntent,
          required: apiContract.schemas.metamaskExtensionDustSweepIntent.required.filter((field) =>
            field !== "nativeQuoteBinding"
          ),
          properties: {
            ...apiContract.schemas.metamaskExtensionDustSweepIntent.properties,
            nativeQuoteBinding: undefined,
          },
        },
      },
    } as unknown as typeof apiContract;

    expect(metamaskExtensionIntentContractGate(malformedContract)).toEqual(
      expect.objectContaining({
        id: "metamask-extension-intent-contract",
        status: "fail",
        message: expect.stringContaining("required fields"),
      }),
    );
  });

  it("fails readiness when the MetaMask Extension intent omits native execute binding", () => {
    const malformedContract = {
      ...apiContract,
      schemas: {
        ...apiContract.schemas,
        metamaskExtensionDustSweepIntent: {
          ...apiContract.schemas.metamaskExtensionDustSweepIntent,
          required: apiContract.schemas.metamaskExtensionDustSweepIntent.required.filter((field) =>
            field !== "nativeExecuteBinding"
          ),
          properties: {
            ...apiContract.schemas.metamaskExtensionDustSweepIntent.properties,
            nativeExecuteBinding: undefined,
          },
        },
      },
    } as unknown as typeof apiContract;

    expect(metamaskExtensionIntentContractGate(malformedContract)).toEqual(
      expect.objectContaining({
        id: "metamask-extension-intent-contract",
        status: "fail",
        message: expect.stringContaining("required fields"),
      }),
    );
  });

  it("fails readiness when the MetaMask Extension native execute binding loses mode-aware destinations", () => {
    const malformedContract = {
      ...apiContract,
      schemas: {
        ...apiContract.schemas,
        metamaskExtensionDustSweepIntent: {
          ...apiContract.schemas.metamaskExtensionDustSweepIntent,
          properties: {
            ...apiContract.schemas.metamaskExtensionDustSweepIntent.properties,
            nativeExecuteBinding: {
              ...apiContract.schemas.metamaskExtensionDustSweepIntent.properties.nativeExecuteBinding,
              allOf: [],
            },
          },
        },
      },
    } as unknown as typeof apiContract;

    expect(metamaskExtensionIntentContractGate(malformedContract)).toEqual(
      expect.objectContaining({
        id: "metamask-extension-intent-contract",
        status: "fail",
        message: expect.stringContaining("destination mode binding"),
      }),
    );
  });

  it("fails when the local security audit fails", () => {
    const rootDir = createReleaseRoot({
      build: "tsc -p tsconfig.json",
      test: "vitest run",
      "setup:windows": "powershell -NoProfile -File scripts/setup-windows.ps1",
      "setup:portable": "node scripts/setup-portable.mjs",
      doctor: "tsx src/doctor.ts",
      "env:diagnose": "tsx src/envDiagnostics.ts",
      "e2e:local": "tsx src/localE2e.ts",
      "e2e:live-readonly": "tsx src/liveReadonlyMatrix.ts",
      "e2e:live-execute": "tsx src/liveExecuteMatrix.ts",
      "registry:sign": "tsx src/signTokenRegistry.ts",
      "registry:verify": "tsx src/verifyTokenRegistry.ts",
      "curation:status": "tsx src/statusTokenCuration.ts",
      "curation:provider-evidence": "tsx src/createTokenCurationProviderEvidence.ts",
      "curation:positive-evidence": "tsx src/createTokenCurationPositiveEvidence.ts",
      "storage:migrate": "tsx src/storageMaintenance.ts",
      "chains:audit": "tsx src/chainSurfaceAudit.ts",
      "security:audit-local": "tsx src/securityAudit.ts",
      "release:manifest": "tsx src/releaseManifest.ts",
      "release:bundle": "tsx src/releaseBundle.ts",
      "release:verify-bundle": "tsx src/releaseBundleVerify.ts",
      "release:sign-bundle": "tsx src/signReleaseBundle.ts",
      "release:verify-signature": "tsx src/verifyReleaseBundleSignature.ts",
      start: "node dist/src/server.js",
      "start:cli": "node dist/src/index.js",
      "doctor:prod": "node dist/src/doctor.js",
      unsafe: "tsx src/index.ts --execute --yes-i-understand-this-executes-real-swaps",
    });

    const report = buildReleaseReadinessReport({
      packageJsonPath: join(rootDir, "package.json"),
      docsDir: join(rootDir, "docs"),
      rootDir,
    });

    expect(report.ok).toBe(false);
    expect(report.gates).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "security-audit-local",
        status: "fail",
        message: expect.stringContaining("script-no-one-click-real-execute"),
      }),
    ]));
  });

  it("fails when production runtime scripts depend on dev-only tsx", () => {
    const rootDir = createReleaseRoot({
      build: "tsc -p tsconfig.json",
      test: "vitest run",
      "setup:windows": "powershell -NoProfile -File scripts/setup-windows.ps1",
      "setup:portable": "node scripts/setup-portable.mjs",
      doctor: "tsx src/doctor.ts",
      "env:diagnose": "tsx src/envDiagnostics.ts",
      "e2e:local": "tsx src/localE2e.ts",
      "e2e:live-readonly": "tsx src/liveReadonlyMatrix.ts",
      "e2e:live-execute": "tsx src/liveExecuteMatrix.ts",
      "registry:sign": "tsx src/signTokenRegistry.ts",
      "registry:verify": "tsx src/verifyTokenRegistry.ts",
      "curation:status": "tsx src/statusTokenCuration.ts",
      "curation:provider-evidence": "tsx src/createTokenCurationProviderEvidence.ts",
      "curation:positive-evidence": "tsx src/createTokenCurationPositiveEvidence.ts",
      "storage:migrate": "tsx src/storageMaintenance.ts",
      "chains:audit": "tsx src/chainSurfaceAudit.ts",
      "security:audit-local": "tsx src/securityAudit.ts",
      "release:manifest": "tsx src/releaseManifest.ts",
      "release:bundle": "tsx src/releaseBundle.ts",
      "release:verify-bundle": "tsx src/releaseBundleVerify.ts",
      "release:sign-bundle": "tsx src/signReleaseBundle.ts",
      "release:verify-signature": "tsx src/verifyReleaseBundleSignature.ts",
      start: "tsx src/server.ts",
      "start:cli": "node dist/src/index.js",
      "doctor:prod": "node dist/src/doctor.js",
    });

    const report = buildReleaseReadinessReport({
      packageJsonPath: join(rootDir, "package.json"),
      docsDir: join(rootDir, "docs"),
      rootDir,
    });

    expect(report.ok).toBe(false);
    expect(report.gates).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "script-start-prod",
        status: "fail",
        message: expect.stringContaining("node dist/src/server.js"),
      }),
    ]));
  });

  it("fails when compiled release runtime entrypoints are missing", () => {
    const rootDir = createReleaseRoot(completeScripts(), { compiledRuntime: false });

    const report = buildReleaseReadinessReport({
      packageJsonPath: join(rootDir, "package.json"),
      docsDir: join(rootDir, "docs"),
      rootDir,
    });

    expect(report.ok).toBe(false);
    expect(report.gates).toContainEqual(
      expect.objectContaining({
        id: "compiled-runtime-present",
        status: "fail",
        message: expect.stringContaining("dist/src/server.js"),
      }),
    );
  });

  it("fails when compiled release runtime is older than source files", () => {
    const rootDir = createReleaseRoot(completeScripts(), { staleRuntime: true });

    const report = buildReleaseReadinessReport({
      packageJsonPath: join(rootDir, "package.json"),
      docsDir: join(rootDir, "docs"),
      rootDir,
    });

    expect(report.ok).toBe(false);
    expect(report.gates).toContainEqual(
      expect.objectContaining({
        id: "compiled-runtime-fresh",
        status: "fail",
        message: expect.stringContaining("Run npm run build"),
      }),
    );
  });

  it("fails when one stale module is masked by a newer unrelated runtime file", () => {
    const rootDir = createReleaseRoot(completeScripts());
    const oldTime = new Date("2026-01-01T00:00:00Z");
    const futureTime = new Date("2027-01-01T00:00:00Z");
    utimesSync(join(rootDir, "dist", "src", "index.js"), oldTime, oldTime);
    utimesSync(join(rootDir, "dist", "src", "doctor.js"), futureTime, futureTime);

    const report = buildReleaseReadinessReport({
      packageJsonPath: join(rootDir, "package.json"),
      docsDir: join(rootDir, "docs"),
      rootDir,
    });

    expect(report.gates).toContainEqual(expect.objectContaining({
      id: "compiled-runtime-fresh",
      status: "fail",
    }));
  });

  it("fails when shipped token registry entries are missing curation metadata", () => {
    const rootDir = createReleaseRoot(completeScripts());
    writeTokenRegistryFixture(rootDir, [
        {
          chainId: 1,
          token: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
          symbol: "USDC",
          decimals: 6,
          riskLevel: "unknown",
          riskReasons: ["Metadata only"],
          executableByDefault: false,
        },
      ]);

    const report = buildReleaseReadinessReport({
      packageJsonPath: join(rootDir, "package.json"),
      docsDir: join(rootDir, "docs"),
      rootDir,
    });

    expect(report.ok).toBe(false);
    expect(report.gates).toContainEqual(
      expect.objectContaining({
        id: "token-registry-curation",
        status: "fail",
        message: expect.stringContaining("1 token registry curation finding"),
      }),
    );
  });

  it("fails when detached token registry signature metadata is stale", () => {
    const rootDir = createReleaseRoot(completeScripts());
    writeFileSync(
      join(rootDir, "config", "token-registry.json.sig.json"),
      JSON.stringify({
        alg: "ed25519",
        registrySha256: "0".repeat(64),
        registryByteLength: 1,
        signedAtUnixSeconds: 1,
        signature: "AA==",
      }, null, 2),
      "utf8",
    );

    const report = buildReleaseReadinessReport({
      packageJsonPath: join(rootDir, "package.json"),
      docsDir: join(rootDir, "docs"),
      rootDir,
    });

    expect(report.ok).toBe(false);
    expect(report.gates).toContainEqual(
      expect.objectContaining({
        id: "token-registry-detached-signature-metadata",
        status: "fail",
        message: expect.stringContaining("does not match current registry bytes"),
      }),
    );
  });

  it("fails when the shipped token registry public key does not verify the signature", () => {
    const rootDir = createReleaseRoot(completeScripts());
    const { publicKey } = generateKeyPairSync("ed25519");
    writeFileSync(
      join(rootDir, "config", "token-registry-public.pem"),
      publicKey.export({ type: "spki", format: "pem" }),
    );

    const report = buildReleaseReadinessReport({
      packageJsonPath: join(rootDir, "package.json"),
      docsDir: join(rootDir, "docs"),
      rootDir,
    });

    expect(report.gates).toContainEqual(
      expect.objectContaining({
        id: "token-registry-detached-signature-verification",
        status: "fail",
      }),
    );
  });
});

function completeScripts(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    build: "tsc -p tsconfig.json",
    test: "vitest run",
    "setup:windows": "powershell -NoProfile -File scripts/setup-windows.ps1",
    "setup:portable": "node scripts/setup-portable.mjs",
    doctor: "tsx src/doctor.ts",
    "env:diagnose": "tsx src/envDiagnostics.ts",
    "e2e:local": "tsx src/localE2e.ts",
    "e2e:live-readonly": "tsx src/liveReadonlyMatrix.ts",
    "e2e:live-execute": "tsx src/liveExecuteMatrix.ts",
    "registry:sign": "tsx src/signTokenRegistry.ts",
    "registry:verify": "tsx src/verifyTokenRegistry.ts",
    "curation:status": "tsx src/statusTokenCuration.ts",
    "curation:provider-evidence": "tsx src/createTokenCurationProviderEvidence.ts",
    "curation:positive-evidence": "tsx src/createTokenCurationPositiveEvidence.ts",
    "storage:migrate": "tsx src/storageMaintenance.ts",
    "chains:audit": "tsx src/chainSurfaceAudit.ts",
    "ci:verify-portable-release": "node scripts/verify-portable-release.mjs",
    "security:audit-local": "tsx src/securityAudit.ts",
    "release:manifest": "tsx src/releaseManifest.ts",
    "release:bundle": "tsx src/releaseBundle.ts",
    "release:verify-bundle": "tsx src/releaseBundleVerify.ts",
    "release:sign-bundle": "tsx src/signReleaseBundle.ts",
    "release:verify-signature": "tsx src/verifyReleaseBundleSignature.ts",
    "skill:package": "tsx src/skillPackage.ts",
    "skill:verify-package": "tsx src/skillPackageVerify.ts",
    "skill:sign-package": "tsx src/signReleaseBundle.ts",
    "skill:verify-signature": "tsx src/verifyReleaseBundleSignature.ts",
    start: "node dist/src/server.js",
    "start:cli": "node dist/src/index.js",
    "doctor:prod": "node dist/src/doctor.js",
    ...overrides,
  };
}

function createReleaseRoot(
  scripts: Record<string, string>,
  options: { compiledRuntime?: boolean; staleRuntime?: boolean } = {},
): string {
  const rootDir = mkdtempSync(join(tmpdir(), "sweep-release-readiness-"));
  writeFileSync(
    join(rootDir, "package.json"),
    JSON.stringify({ name: "sweep", version: "0.1.0", scripts }, null, 2),
    "utf8",
  );
  writeFileSync(join(rootDir, "package-lock.json"), "{}\n", "utf8");
  writeFileSync(join(rootDir, "tsconfig.json"), "{}\n", "utf8");
  writeFileSync(join(rootDir, "README.md"), "# Sweep\n", "utf8");
  writeFileSync(join(rootDir, ".env.example"), "MM_CLI_PATH=\n", "utf8");

  mkdirSync(join(rootDir, "src"));
  writeFileSync(join(rootDir, "src", "index.ts"), "export {};\n", "utf8");
  writeFileSync(join(rootDir, "src", "securityAudit.ts"), "export {};\n", "utf8");
  if (options.compiledRuntime !== false) {
    mkdirSync(join(rootDir, "dist", "src"), { recursive: true });
    writeFileSync(join(rootDir, "dist", "src", "server.js"), "export {};\n", "utf8");
    writeFileSync(join(rootDir, "dist", "src", "index.js"), "export {};\n", "utf8");
    writeFileSync(join(rootDir, "dist", "src", "doctor.js"), "export {};\n", "utf8");
    writeFileSync(join(rootDir, "dist", "src", "securityAudit.js"), "export {};\n", "utf8");
    if (options.staleRuntime) {
      const oldTime = new Date("2026-01-01T00:00:00Z");
      utimesSync(join(rootDir, "dist", "src", "server.js"), oldTime, oldTime);
      utimesSync(join(rootDir, "dist", "src", "index.js"), oldTime, oldTime);
      utimesSync(join(rootDir, "dist", "src", "doctor.js"), oldTime, oldTime);
    }
  }

  mkdirSync(join(rootDir, "scripts"));
  writeFileSync(join(rootDir, "scripts", "setup-portable.mjs"), "export {};\n", "utf8");
  writeFileSync(join(rootDir, "scripts", "setup-windows.ps1"), "Write-Host setup\n", "utf8");
  writeFileSync(join(rootDir, "scripts", "verify-portable-release.mjs"), "export {};\n", "utf8");

  mkdirSync(join(rootDir, "config"));
  writeTokenRegistryFixture(rootDir, []);

  mkdirSync(join(rootDir, "docs"));
  writeFileSync(join(rootDir, "docs", "security-threat-model.md"), "# Threat model\n", "utf8");
  writeFileSync(
    join(rootDir, "docs", "security-review-checklist.md"),
    `## Current Red Lines\n@metamask/agent-wallet \`${REVIEWED_AGENT_WALLET_CLI_VERSION}\`\n- Do not execute real swaps in automated tests.\n`,
    "utf8",
  );
  writeFileSync(join(rootDir, "docs", "security-review-report.md"), "# Security review\n", "utf8");
  writeFileSync(join(rootDir, "docs", "demo-consensys.md"), "# Demo\n", "utf8");
  writeFileSync(join(rootDir, "docs", "demo-script.md"), "# Demo script\n", "utf8");
  writeFileSync(
    join(rootDir, "docs", "controlled-canary-checklist.md"),
    [
      "# Canary checklist",
      "Changing token or native-asset selection invalidates the previous Preview and consent; run a fresh Preview and collect fresh exact consent before any later execute attempt.",
      "run this check only after terminal success; `awaiting_mfa`, `approved`, `pending`, or `broadcasted` is not enough evidence for replay safety;",
      "",
    ].join("\n"),
    "utf8",
  );
  writeFileSync(join(rootDir, "docs", "external-security-review.md"), "# External security review\n", "utf8");
  writeFileSync(
    join(rootDir, "docs", "windows-install-runbook.md"),
    `# Windows\n@metamask/agent-wallet \`${REVIEWED_AGENT_WALLET_CLI_VERSION}\` requires Node.js \`>=22.18\`.\n`,
    "utf8",
  );
  writeFileSync(
    join(rootDir, "docs", "goal-v3-agent-wallet-v6.md"),
    `# Active\n@metamask/agent-wallet\` \`${REVIEWED_AGENT_WALLET_CLI_VERSION}\` on Node\n\`>=22.18\`\n`,
    "utf8",
  );
  writeFileSync(join(rootDir, "docs", "api-contract.md"), "# API contract\n", "utf8");
  writeFileSync(join(rootDir, "docs", "token-registry-governance.md"), "# Token registry governance\n", "utf8");
  writeFileSync(
    join(rootDir, "docs", "external-provider-execution-validation.md"),
    "# External provider execution validation\n",
    "utf8",
  );
  writeFileSync(join(rootDir, "docs", "skill-package-lifecycle.md"), "# Skill package lifecycle\n", "utf8");
  writeFileSync(
    join(rootDir, "docs", "service-fee-design.md"),
    `# Service fee design\n@metamask/agent-wallet \`${REVIEWED_AGENT_WALLET_CLI_VERSION}\`\n`,
    "utf8",
  );
  mkdirSync(join(rootDir, "docs", "decisions"), { recursive: true });
  writeFileSync(join(rootDir, "docs", "decisions", "README.md"), "# Decision index\n", "utf8");
  writeFileSync(
    join(rootDir, "docs", "decisions", "0003-exact-agent-wallet-cli-version.md"),
    "# Historical CLI decision\n\nStatus: Superseded by [ADR 0005](0005-trusted-agent-wallet-cli-resolution.md)\n",
    "utf8",
  );
  writeFileSync(
    join(rootDir, "docs", "decisions", "0004-service-fee-activation-boundary.md"),
    "# Service fee activation boundary\n",
    "utf8",
  );
  return rootDir;
}

function writeTokenRegistryFixture(rootDir: string, entries: unknown[]): void {
  const rawRegistry = `${JSON.stringify(entries, null, 2)}\n`;
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const signature = sign(null, Buffer.from(rawRegistry), privateKey).toString("base64");
  writeFileSync(join(rootDir, "config", "token-registry.json"), rawRegistry, "utf8");
  writeFileSync(
    join(rootDir, "config", "token-registry-public.pem"),
    publicKey.export({ type: "spki", format: "pem" }),
  );
  writeFileSync(
    join(rootDir, "config", "token-registry.json.sig.json"),
    JSON.stringify({
      alg: "ed25519",
      registrySha256: createHash("sha256").update(rawRegistry).digest("hex"),
      registryByteLength: Buffer.byteLength(rawRegistry),
      signedAtUnixSeconds: 1,
      signature,
    }, null, 2),
    "utf8",
  );
}

function releaseCanaryEvidence(
  mode: "per-chain-native" | "single-destination",
  generatedAtUnixSeconds: number,
): LiveCanaryEvidenceWriteInput {
  const singleDestination = mode === "single-destination";
  return {
    mode,
    generatedAtUnixSeconds,
    sourceChainCount: 1,
    submittedOperationCount: 1,
    explicitDestination: singleDestination,
    crossChain: singleDestination,
    bridgeUsed: singleDestination,
    freshPreviewBindingVerified: true,
    activeAgentWalletBindingVerified: true,
    tokenRegistryBindingVerified: true,
    operationCountCapVerified: true,
    guardModeVerified: true,
    serviceFeeEnabled: false,
    mfaCompleted: true,
    terminalStatus: "completed",
    terminalSuccess: true,
    postExecutionReadOnlyVerified: true,
    repeatSubmitDuplicatePreventionVerified: true,
    estimatedFeeTotalUsd: "0.10",
    maxFeePerOperationUsd: "1",
  };
}
