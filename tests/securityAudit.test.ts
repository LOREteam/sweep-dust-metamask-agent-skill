import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import { buildSecurityAuditReport, runSecurityAuditCli } from "../src/cli/securityAudit.js";

const requiredScripts = {
  build: "tsc -p tsconfig.json",
  test: "npm run typecheck:tests && vitest run",
  "typecheck:tests": "tsc -p tsconfig.tests.json",
  "setup:windows": "powershell -NoProfile -File scripts/setup-windows.ps1",
  "setup:portable": "node scripts/setup-portable.mjs",
  "agent-wallet:quote-shape-probe": "node scripts/safe-mm-quote-field-probe.mjs",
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
  "release:check": "tsx src/releaseCheck.ts",
  "release:manifest": "tsx src/releaseManifest.ts",
  "release:bundle": "tsx src/releaseBundle.ts",
  "release:verify-bundle": "tsx src/releaseBundleVerify.ts",
  "release:sign-bundle": "tsx src/signReleaseBundle.ts",
  "release:verify-signature": "tsx src/verifyReleaseBundleSignature.ts",
  "skill:package": "tsx src/skillPackage.ts",
  "skill:verify-package": "tsx src/skillPackageVerify.ts",
  "skill:sign-package": "tsx src/signReleaseBundle.ts",
  "skill:verify-signature": "tsx src/verifyReleaseBundleSignature.ts",
  "security:audit-local": "tsx src/securityAudit.ts",
  "security:sbom": "npm sbom --sbom-format cyclonedx --omit dev",
};

describe("security audit", () => {
  it("passes when release files, scripts, and docs keep real swaps behind guarded paths", () => {
    const rootDir = createAuditRoot(requiredScripts);

    const report = buildSecurityAuditReport({ rootDir, generatedAtUnixSeconds: 111 });

    expect(report.ok).toBe(true);
    expect(report.generatedAtUnixSeconds).toBe(111);
    expect(report.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "release-manifest-forbidden-paths", status: "pass" }),
        expect.objectContaining({ id: "script-security-audit-local", status: "pass" }),
        expect.objectContaining({ id: "script-ci-verify-portable-release", status: "pass" }),
        expect.objectContaining({ id: "script-release-bundle", status: "pass" }),
        expect.objectContaining({ id: "script-release-verify-bundle", status: "pass" }),
        expect.objectContaining({ id: "script-release-sign-bundle", status: "pass" }),
        expect.objectContaining({ id: "script-release-verify-signature", status: "pass" }),
        expect.objectContaining({ id: "script-skill-package", status: "pass" }),
        expect.objectContaining({ id: "script-skill-verify-package", status: "pass" }),
        expect.objectContaining({ id: "skill-package-source-allowlist", status: "pass" }),
        expect.objectContaining({ id: "skill-portable-surface", status: "pass" }),
        expect.objectContaining({ id: "skill-public-output-prohibitions", status: "pass" }),
        expect.objectContaining({ id: "script-registry-verify", status: "pass" }),
        expect.objectContaining({ id: "script-test-enforces-typecheck", status: "pass" }),
        expect.objectContaining({ id: "script-no-one-click-real-execute", status: "pass" }),
        expect.objectContaining({ id: "script-no-av-sensitive-powershell-flags", status: "pass" }),
        expect.objectContaining({ id: "script-no-install-lifecycle-hooks", status: "pass" }),
        expect.objectContaining({ id: "source-safe-mm-quote-field-probe", status: "pass" }),
        expect.objectContaining({ id: "package-lock-supply-chain", status: "pass" }),
        expect.objectContaining({ id: "supported-chain-catalog-consistent", status: "pass" }),
        expect.objectContaining({ id: "source-no-cli-error-object-coercion", status: "pass" }),
        expect.objectContaining({ id: "source-no-hidden-sweep-mode-fallback", status: "pass" }),
        expect.objectContaining({ id: "source-planner-destination-coverage", status: "pass" }),
        expect.objectContaining({ id: "source-skill-preview-no-aggregate-total-cap", status: "pass" }),
        expect.objectContaining({ id: "source-skill-preview-no-advanced-slippage-input", status: "pass" }),
        expect.objectContaining({ id: "source-skill-preview-no-advanced-slippage-output", status: "pass" }),
        expect.objectContaining({ id: "source-skill-preflight-capability-summary", status: "pass" }),
        expect.objectContaining({ id: "source-agent-wallet-experimental-quote-flags-disabled", status: "pass" }),
        expect.objectContaining({ id: "source-agent-wallet-trusted-cli-resolver", status: "pass" }),
        expect.objectContaining({ id: "source-web-preview-no-raw-skipped-reason", status: "pass" }),
        expect.objectContaining({ id: "source-safe-preview-summary-whitelist", status: "pass" }),
        expect.objectContaining({ id: "source-preview-token-selection-invalidates-retained-preview", status: "pass" }),
        expect.objectContaining({ id: "source-live-readonly-progress-jsonl-allowlist", status: "pass" }),
        expect.objectContaining({ id: "source-live-execute-summary-redacts-binding-hashes", status: "pass" }),
        expect.objectContaining({ id: "source-execute-entrypoints-require-lease", status: "pass" }),
        expect.objectContaining({ id: "source-public-execution-final-amount-redaction", status: "pass" }),
        expect.objectContaining({ id: "source-api-contract-skipped-diagnostics", status: "pass" }),
        expect.objectContaining({ id: "doc-current-red-lines", status: "pass" }),
        expect.objectContaining({ id: "doc-native-agent-wallet-read-only-output-rejection", status: "pass" }),
        expect.objectContaining({ id: "doc-external-security-review-native-read-only-boundary", status: "pass" }),
        expect.objectContaining({ id: "doc-external-security-review-live-readiness-evidence", status: "pass" }),
        expect.objectContaining({ id: "doc-service-fee-design", status: "pass" }),
        expect.objectContaining({ id: "doc-service-fee-terminal-success-only", status: "pass" }),
        expect.objectContaining({ id: "doc-service-fee-partial-failure-accounting", status: "pass" }),
        expect.objectContaining({ id: "doc-service-fee-user-visible-before-consent", status: "pass" }),
        expect.objectContaining({ id: "doc-decision-index", status: "pass" }),
        expect.objectContaining({ id: "doc-service-fee-activation-boundary", status: "pass" }),
        expect.objectContaining({ id: "doc-canary-per-chain-native-required", status: "pass" }),
        expect.objectContaining({
          id: "doc-canary-per-chain-native-terminal-readonly-verification",
          status: "pass",
        }),
        expect.objectContaining({ id: "doc-canary-single-destination-required", status: "pass" }),
        expect.objectContaining({
          id: "doc-canary-single-destination-terminal-readonly-verification",
          status: "pass",
        }),
        expect.objectContaining({ id: "doc-canary-token-selection-fresh-preview", status: "pass" }),
        expect.objectContaining({ id: "doc-canary-repeat-submit-terminal-only", status: "pass" }),
        expect.objectContaining({ id: "doc-canary-public-report-redaction", status: "pass" }),
        expect.objectContaining({ id: "doc-canary-bounded-evidence-template", status: "pass" }),
        expect.objectContaining({ id: "doc-canary-binding-booleans", status: "pass" }),
        expect.objectContaining({ id: "doc-canary-ordinary-user-no-internal-bindings", status: "pass" }),
        expect.objectContaining({ id: "doc-canary-readonly-not-terminal-success", status: "pass" }),
        expect.objectContaining({ id: "doc-canary-hash-observed-not-terminal-success", status: "pass" }),
        expect.objectContaining({ id: "doc-canary-user-only-wallet-approval", status: "pass" }),
        expect.objectContaining({ id: "doc-agent-wallet-parse-shape-key-redaction", status: "pass" }),
        expect.objectContaining({ id: "doc-agent-wallet-compound-parse-shape-key-redaction", status: "pass" }),
        expect.objectContaining({ id: "doc-skill-large-wallet-preview-cap", status: "pass" }),
        expect.objectContaining({ id: "doc-executor-terminal-success-required", status: "pass" }),
      ]),
    );
  });

  it("fails when the service fee design omits terminal-success-only charging", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      serviceFeeDesign: baseServiceFeeDesign().replace(
        "Failed, cancelled, blocked, MFA-pending, and uncertain states collect zero fee.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "doc-service-fee-terminal-success-only",
      status: "fail",
    }));
  });

  it("fails when the service fee design omits partial failure accounting", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      serviceFeeDesign: baseServiceFeeDesign().replace(
        "For partial execution, charge only successful operations and reconcile each operation once.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "doc-service-fee-partial-failure-accounting",
      status: "fail",
    }));
  });

  it("fails when the canary checklist omits the required per-chain-native canary", () => {
    const rootDir = createAuditRoot(requiredScripts);
    const checklistPath = join(rootDir, "docs", "controlled-canary-checklist.md");
    writeFileSync(
      checklistPath,
      readFileSync(checklistPath, "utf8").replace(
        "- `per-chain-native`: execute one tightly bounded operation that leaves dust in\n  the source chain native token.\n",
        "",
      ),
      "utf8",
    );

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "doc-canary-per-chain-native-required",
      status: "fail",
    }));
  });

  it("fails when the canary checklist omits the required single-destination canary", () => {
    const rootDir = createAuditRoot(requiredScripts);
    const checklistPath = join(rootDir, "docs", "controlled-canary-checklist.md");
    writeFileSync(
      checklistPath,
      readFileSync(checklistPath, "utf8").replace(
        "- `single-destination`: execute one tightly bounded operation into an explicit\n  destination chain and native token.\n",
        "",
      ),
      "utf8",
    );

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "doc-canary-single-destination-required",
      status: "fail",
    }));
  });

  it("fails when the per-chain-native canary omits terminal source-chain read-only verification", () => {
    const rootDir = createAuditRoot(requiredScripts);
    const checklistPath = join(rootDir, "docs", "controlled-canary-checklist.md");
    writeFileSync(
      checklistPath,
      readFileSync(checklistPath, "utf8").replace(
        "Per-chain-native canary must record terminal success plus post-execution\n  read-only verification on the source chain.",
        "terminal success only",
      ),
      "utf8",
    );

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "doc-canary-per-chain-native-terminal-readonly-verification",
      status: "fail",
    }));
  });

  it("fails when the single-destination canary omits destination-effect read-only verification", () => {
    const rootDir = createAuditRoot(requiredScripts);
    const checklistPath = join(rootDir, "docs", "controlled-canary-checklist.md");
    writeFileSync(
      checklistPath,
      readFileSync(checklistPath, "utf8").replace(
        "Single-destination canary must record terminal success plus post-execution\n  read-only verification of the expected destination effect.",
        "terminal success only",
      ),
      "utf8",
    );

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "doc-canary-single-destination-terminal-readonly-verification",
      status: "fail",
    }));
  });

  it("fails when the canary checklist does not forbid unattended real swaps", () => {
    const rootDir = createAuditRoot(requiredScripts);
    const checklistPath = join(rootDir, "docs", "controlled-canary-checklist.md");
    writeFileSync(
      checklistPath,
      readFileSync(checklistPath, "utf8").replace(
        "Do not run real swaps from CI, release checks, or unattended Codex work.\n",
        "",
      ),
      "utf8",
    );

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "doc-canary-no-unattended-real-swaps",
      status: "fail",
    }));
  });

  it("fails when the canary checklist does not require a fresh Preview after token selection changes", () => {
    const rootDir = createAuditRoot(requiredScripts);
    writeFileSync(
      join(rootDir, "docs", "controlled-canary-checklist.md"),
      "# Controlled canary checklist\n",
      "utf8",
    );

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "doc-canary-token-selection-fresh-preview",
      status: "fail",
    }));
  });

  it("fails when the canary checklist omits public report redaction", () => {
    const rootDir = createAuditRoot(requiredScripts);
    writeFileSync(
      join(rootDir, "docs", "controlled-canary-checklist.md"),
      [
        "# Controlled canary checklist",
        "Changing token or native-asset selection invalidates the previous Preview and consent; run a fresh Preview and collect fresh exact consent before any later execute attempt.",
        "run this check only after terminal success; `awaiting_mfa`, `approved`, `pending`, or `broadcasted` is not enough evidence for replay safety;",
        "",
      ].join("\n"),
      "utf8",
    );

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "doc-canary-public-report-redaction",
      status: "fail",
    }));
  });

  it("fails when the canary checklist omits the bounded evidence template", () => {
    const rootDir = createAuditRoot(requiredScripts);
    const checklistPath = join(rootDir, "docs", "controlled-canary-checklist.md");
    writeFileSync(
      checklistPath,
      readFileSync(checklistPath, "utf8").replace(
        "Canary evidence records must use this bounded public template instead of raw\nCLI output:",
        "Canary evidence records may include operator notes.",
      ),
      "utf8",
    );

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "doc-canary-bounded-evidence-template",
      status: "fail",
    }));
  });

  it("fails when the canary checklist omits safe binding booleans from the evidence template", () => {
    const rootDir = createAuditRoot(requiredScripts);
    const checklistPath = join(rootDir, "docs", "controlled-canary-checklist.md");
    writeFileSync(
      checklistPath,
      readFileSync(checklistPath, "utf8").replace(
        "- fresh Preview binding verified boolean;\n- active Agent Wallet binding verified boolean;\n- token registry binding verified boolean;\n- operation-count cap verified boolean;\n",
        "",
      ),
      "utf8",
    );

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "doc-canary-binding-booleans",
      status: "fail",
    }));
  });

  it("fails when the canary checklist lets read-only Preview evidence count as terminal success", () => {
    const rootDir = createAuditRoot(requiredScripts);
    writeFileSync(
      join(rootDir, "docs", "controlled-canary-checklist.md"),
      [
        "# Controlled canary checklist",
        "- `per-chain-native`: execute one tightly bounded operation that leaves dust in\n  the source chain native token.",
        "- `single-destination`: execute one tightly bounded operation into an explicit\n  destination chain and native token.",
        "Changing token or native-asset selection invalidates the previous Preview and consent; run a fresh Preview and collect fresh exact consent before any later execute attempt.",
        "run this check only after terminal success; `awaiting_mfa`, `approved`, `pending`, or `broadcasted` is not enough evidence for replay safety;",
        "Public canary reports must not expose wallet addresses, quote IDs, polling IDs, transaction hashes, token addresses, calldata, raw diagnostics, `.env` values, preview hashes, token registry hashes, or internal Preview/session tokens.",
        "The ordinary user must not type or see wallet addresses, `.env` values, `previewHash`, `tokenRegistryHash`, quote handles, token addresses, calldata, raw diagnostics, or internal Preview/session tokens.",
        "",
      ].join("\n"),
      "utf8",
    );

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "doc-canary-readonly-not-terminal-success",
      status: "fail",
    }));
  });

  it("fails when the canary checklist lets hash-only evidence count as terminal success", () => {
    const rootDir = createAuditRoot(requiredScripts);
    const checklistPath = join(rootDir, "docs", "controlled-canary-checklist.md");
    writeFileSync(
      checklistPath,
      readFileSync(checklistPath, "utf8").replace(
        "`transaction_hash_observed` and `user_operation_hash_observed` are not\n  terminal canary success by themselves; they still require terminal Agent\n  Wallet success plus post-execution read-only verification;",
        "Observed transaction or user-operation hashes may count as canary success.",
      ),
      "utf8",
    );

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "doc-canary-hash-observed-not-terminal-success",
      status: "fail",
    }));
  });

  it("fails when the canary checklist does not require user-only wallet approval", () => {
    const rootDir = createAuditRoot(requiredScripts);
    writeFileSync(
      join(rootDir, "docs", "controlled-canary-checklist.md"),
      [
        "# Controlled canary checklist",
        "Do not run real swaps from CI, release checks, or unattended Codex work.",
        "- `per-chain-native`: execute one tightly bounded operation that leaves dust in\n  the source chain native token.",
        "- `single-destination`: execute one tightly bounded operation into an explicit\n  destination chain and native token.",
        "Changing token or native-asset selection invalidates the previous Preview and consent; run a fresh Preview and collect fresh exact consent before any later execute attempt.",
        "run this check only after terminal success; `awaiting_mfa`, `approved`, `pending`, or `broadcasted` is not enough evidence for replay safety;",
        "Public canary reports must not expose wallet addresses, quote IDs, polling IDs, transaction hashes, token addresses, calldata, raw diagnostics, `.env` values, preview hashes, token registry hashes, or internal Preview/session tokens.",
        "The ordinary user must not type or see wallet addresses, `.env` values, `previewHash`, `tokenRegistryHash`, quote handles, token addresses, calldata, raw diagnostics, or internal Preview/session tokens.",
        "Read-only Preview and summary-only evidence never count as execute consent or terminal canary success; real-swap readiness still requires fresh exact consent, MFA completion when required, terminal Agent Wallet success, and post-execution read-only verification.",
        "",
      ].join("\n"),
      "utf8",
    );

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "doc-canary-user-only-wallet-approval",
      status: "fail",
    }));
  });


  it("fails if a package script embeds real execute consent", () => {
    const rootDir = createAuditRoot({
      ...requiredScripts,
      unsafe: "tsx src/index.ts --execute --yes-i-understand-this-executes-real-swaps",
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "script-no-one-click-real-execute",
          status: "fail",
          message: expect.stringContaining("unsafe"),
        }),
      ]),
    );
  });

  it("fails if package scripts use AV-sensitive PowerShell launch flags", () => {
    const rootDir = createAuditRoot({
      ...requiredScripts,
      "setup:windows": "powershell -ExecutionPolicy Bypass -File scripts/setup-windows.ps1",
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "script-no-av-sensitive-powershell-flags",
      status: "fail",
      message: expect.stringContaining("setup:windows"),
    }));
  });

  it("fails if package installation can execute lifecycle hooks", () => {
    const rootDir = createAuditRoot({
      ...requiredScripts,
      postinstall: "node scripts/install.js",
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "script-no-install-lifecycle-hooks",
      status: "fail",
      message: expect.stringContaining("postinstall"),
    }));
  });

  it("fails if the quote field probe regresses to shell execution or false-green output", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      quoteProbeSource: `
import { execFileSync } from "node:child_process";
execFileSync("mm.cmd", process.argv.slice(2), { shell: true });
console.log(JSON.stringify({ ok: true }));
`,
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "source-safe-mm-quote-field-probe",
      status: "fail",
    }));
  });

  it("fails if a production lock entry is unpinned, untrusted, scripted, or unlicensed", () => {
    const rootDir = createAuditRoot(requiredScripts);
    writeFileSync(join(rootDir, "package-lock.json"), JSON.stringify({
      name: "sweep",
      version: "0.1.0",
      lockfileVersion: 3,
      packages: {
        "": { name: "sweep", version: "0.1.0" },
        "node_modules/unsafe": {
          version: "1.0.0",
          resolved: "https://example.invalid/unsafe.tgz",
          integrity: "sha512-AAAA",
          license: "GPL-3.0-only",
          hasInstallScript: true,
        },
      },
    }), "utf8");

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "package-lock-supply-chain",
      status: "fail",
    }));
  });

  it.each([
    [
      "an untrusted registry",
      {
        resolved: "https://example.invalid/build-tool-1.2.3.tgz",
        integrity: testSha512Integrity(1),
      },
    ],
    [
      "a truncated sha512 integrity",
      {
        resolved: "https://registry.npmjs.org/build-tool/-/build-tool-1.2.3.tgz",
        integrity: "sha512-AAAA",
      },
    ],
  ])("fails if a dev lock entry uses %s", (_label, artifact) => {
    const rootDir = createAuditRoot(requiredScripts);
    writeSupplyChainDevDependency(rootDir, {
      name: "build-tool",
      version: "1.2.3",
      license: "MIT",
      ...artifact,
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "package-lock-supply-chain",
      status: "fail",
    }));
  });

  it("fails if a dev dependency gains an unexpected install script", () => {
    const rootDir = createAuditRoot(requiredScripts);
    writeSupplyChainDevDependency(rootDir, {
      name: "esbuild",
      version: "0.28.1",
      resolved: "https://registry.npmjs.org/esbuild/-/esbuild-0.28.1.tgz",
      integrity: testSha512Integrity(2),
      license: "MIT",
      hasInstallScript: true,
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "package-lock-supply-chain",
      status: "fail",
    }));
  });

  it("fails if a dev dependency gains an unreviewed platform-native artifact marker", () => {
    const rootDir = createAuditRoot(requiredScripts);
    writeSupplyChainDevDependency(rootDir, {
      name: "native-build-tool",
      version: "1.2.3",
      resolved: "https://registry.npmjs.org/native-build-tool/-/native-build-tool-1.2.3.tgz",
      integrity: testSha512Integrity(5),
      license: "MIT",
      cpu: ["x64"],
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "package-lock-supply-chain",
      status: "fail",
    }));
  });

  it("accepts only the exact reviewed package, version, and integrity for a scripted dev dependency", () => {
    const rootDir = createAuditRoot(requiredScripts);
    const integrity = testSha512Integrity(3);
    writeSupplyChainDevDependency(rootDir, {
      name: "esbuild",
      version: "0.28.1",
      resolved: "https://registry.npmjs.org/esbuild/-/esbuild-0.28.1.tgz",
      integrity,
      license: "MIT",
      hasInstallScript: true,
      reviewed: true,
    });

    const accepted = buildSecurityAuditReport({ rootDir });
    expect(accepted.checks).toContainEqual(expect.objectContaining({
      id: "package-lock-supply-chain",
      status: "pass",
    }));

    writeSupplyChainDevDependency(rootDir, {
      name: "esbuild",
      version: "0.28.1",
      resolved: "https://registry.npmjs.org/esbuild/-/esbuild-0.28.1.tgz",
      integrity: testSha512Integrity(4),
      license: "MIT",
      hasInstallScript: true,
      reviewedIntegrity: integrity,
    });

    const drifted = buildSecurityAuditReport({ rootDir });
    expect(drifted.checks).toContainEqual(expect.objectContaining({
      id: "package-lock-supply-chain",
      status: "fail",
    }));
  });

  it("fails if the standard test command skips strict test typechecking", () => {
    const rootDir = createAuditRoot({
      ...requiredScripts,
      test: "vitest run",
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "script-test-enforces-typecheck",
      status: "fail",
    }));
  });

  it("fails if .env.example embeds live consent or secret values", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      envExample: [
        "MM_CLI_PATH=",
        "SWEEP_DUST_LIVE_EXECUTE_CONSENT=EXECUTE_REAL_SWAPS",
        `RELAY_API_KEY=${["s", "k", "_live_", "1234567890abcdef"].join("")}`,
        "SWEEP_DUST_TOKEN_REGISTRY_PRIVATE_KEY_PATH=C:\\secure\\registry-private.pem",
      ].join("\n"),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "env-example-no-real-consent-or-secrets",
          status: "fail",
          message: expect.stringContaining("SWEEP_DUST_LIVE_EXECUTE_CONSENT"),
        }),
      ]),
    );
  });

  it("fails if .env.example disables signed token registry enforcement for execute", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      envExample: [
        "MM_CLI_PATH=",
        "SWEEP_DUST_REQUIRE_SIGNED_TOKEN_REGISTRY_FOR_EXECUTE=false",
      ].join("\n"),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "env-example-signed-token-registry-execute-default",
        status: "fail",
      }),
    );
  });

  it("fails if release text files embed credential-like material", () => {
    const stripeKeyFixture = [
      "s",
      "k",
      "_live_",
      "1234567890abcdef1234567890abcdef",
    ].join("");
    const rootDir = createAuditRoot(requiredScripts, {
      readme: [
        "# Sweep",
        "Do not ship this:",
        "-----BEGIN PRIVATE KEY-----",
        stripeKeyFixture,
      ].join("\n"),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "release-public-text-no-credential-material",
          status: "fail",
          message: expect.stringContaining("README.md"),
        }),
      ]),
    );
  });

  it("fails if release text files embed webhook secrets", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      readme: [
        "# Sweep",
        "Webhook example that must not ship:",
        "whsec_1234567890abcdef1234567890abcdef",
      ].join("\n"),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "release-public-text-no-credential-material",
          status: "fail",
          message: expect.stringContaining("README.md"),
        }),
      ]),
    );
  });

  it("fails if release text files embed local Preview session handles", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      readme: [
        "# Sweep",
        "Local Preview handle that must not ship:",
        "preview_abcdefghijklmnopqrstuvwxyzABCDEFGH1234567890",
      ].join("\n"),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "release-public-text-no-credential-material",
          status: "fail",
          message: expect.stringContaining("README.md"),
        }),
      ]),
    );
  });

  it("fails if release text files embed JWT-like tokens", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      readme: [
        "# Sweep",
        "JWT example that must not ship:",
        "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzd2VlcCJ9.signature123456",
      ].join("\n"),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "release-public-text-no-credential-material",
          status: "fail",
          message: expect.stringContaining("README.md"),
        }),
      ]),
    );
  });

  it("fails when the security checklist omits critical red lines", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: "## Current Red Lines\n- Do not execute real swaps in automated tests.\n",
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "doc-red-line-no-public-api",
          status: "fail",
        }),
        expect.objectContaining({
          id: "doc-red-line-no-external-execution",
          status: "fail",
        }),
        expect.objectContaining({
          id: "doc-red-line-no-cli-contract",
          status: "fail",
        }),
      ]),
    );
  });

  it("fails when the security checklist omits the automated real swap test red line", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: `## Current Red Lines
- Do not run \`e2e:live-execute\` unless the current shell explicitly sets every required \`SWEEP_DUST_LIVE_EXECUTE_*\` guard, including the expected wallet, reviewed Preview and registry hashes, consent, route, and bounded caps.
- Do not add external execution until a separate reviewed security design and MetaMask-native binding boundary exist.
- Do not treat Agent Wallet CLI text parsing as a permanent production contract.
- Do not expose the local HTTP API beyond localhost.
- Do not skip Preview and preflight before a real job.
- Do not add tokens to the registry without a curation process and a signed registry update.
- Do not add executable tokens without updating \`docs/token-registry-governance.md\` changelog and rollback criteria.
`,
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-red-line-no-automated-real-swaps",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist lets read-only Preview evidence count as execute success", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: `## Current Red Lines
- Do not execute real swaps in automated tests.
- Do not run \`e2e:live-execute\` unless the current shell explicitly sets every required \`SWEEP_DUST_LIVE_EXECUTE_*\` guard, including the expected wallet, reviewed Preview and registry hashes, consent, route, and bounded caps.
- Do not add external execution until a separate reviewed security design and MetaMask-native binding boundary exist.
- Do not treat Agent Wallet CLI text parsing as a permanent production contract.
- Do not expose the local HTTP API beyond localhost.
- Do not skip Preview and preflight before a real job.
- Do not add tokens to the registry without a curation process and a signed registry update.
- Do not add executable tokens without updating \`docs/token-registry-governance.md\` changelog and rollback criteria.
`,
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "doc-red-line-readonly-not-execute-success",
      status: "fail",
    }));
  });

  it("passes when the security checklist documents every critical red line", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist(),
      productPlan: baseProductPlan(),
      productSpec: baseProductSpec(),
      readme: baseReadme(),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(true);
    expect(report.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "doc-red-line-no-automated-real-swaps", status: "pass" }),
        expect.objectContaining({ id: "doc-red-line-readonly-not-execute-success", status: "pass" }),
        expect.objectContaining({ id: "doc-red-line-no-public-api", status: "pass" }),
        expect.objectContaining({ id: "doc-red-line-no-external-execution", status: "pass" }),
        expect.objectContaining({ id: "doc-red-line-no-cli-contract", status: "pass" }),
      ]),
    );
  });

  it("fails when the token registry governance document is missing", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      tokenRegistryGovernance: null,
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-token-registry-governance",
        status: "fail",
      }),
    );
  });

  it("fails when token registry governance red line is omitted", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Do not add executable tokens without updating `docs/token-registry-governance.md` changelog and rollback criteria.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-red-line-token-registry-governance",
        status: "fail",
      }),
    );
  });

  it("fails when token registry governance omits rollback criteria", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      tokenRegistryGovernance: [
        "# Token Registry Governance",
        "## Curation Criteria",
        "## Changelog",
        "Operators sign the exact registry bytes.",
        "Existing preview intent tokens bind the registry hash.",
        "",
      ].join("\n"),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-token-registry-governance-rollback",
        status: "fail",
      }),
    );
  });

  it("fails when token registry governance omits disabled-safe metadata-only coverage", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      tokenRegistryGovernance: [
        "# Token Registry Governance",
        "## Curation Criteria",
        "bounded `governance` object",
        "## Changelog",
        "## Rollback Criteria",
        "sign the exact registry bytes",
        "Existing preview intent tokens bind the registry hash",
        "",
      ].join("\n"),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-token-registry-governance-disabled-safe",
        status: "fail",
      }),
    );
  });

  it("fails when token registry governance changelog omits a shipped registry entry", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      tokenRegistry: JSON.stringify([
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
        },
      ]),
      tokenRegistryGovernance: [
        "# Token Registry Governance",
        "## Curation Criteria",
        "bounded `governance` object",
        "Release curation fails if a disabled metadata-only entry is still labeled `safe`.",
        "sign the exact registry bytes",
        "Existing preview intent tokens bind the registry hash",
        "## Rollback Criteria",
        "## Changelog",
        "- Chain 59144 LINEA entry intentionally omits the address.",
        "",
      ].join("\n"),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-token-registry-changelog-covers-shipped-entries",
        status: "fail",
      }),
    );
  });

  it("fails when the external provider execution validation document is missing", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      externalProviderValidation: null,
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-external-provider-execution-validation",
        status: "fail",
      }),
    );
  });

  it("fails when external provider validation omits the MetaMask boundary requirement", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      externalProviderValidation: [
        "# External provider execution validation",
        "External provider adapters are not present in the current MVP.",
        "The local backend must never submit third-party `target`, `data`, `selector`, `spender`, `recipient`, permit, approval, or bridge calldata directly.",
        "Future design must keep preview intent binding coverage for MetaMask validation handle digest, reviewed preview intent digest, and expiry.",
        "",
      ].join("\n"),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-external-provider-validation-metamask-boundary",
        status: "fail",
      }),
    );
  });

  it("fails when external provider validation omits prototype payload rejection", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      externalProviderValidation: [
        "# External provider execution validation",
        "External provider adapters are not present in the current MVP.",
        "MetaMask exposes a native validation boundary.",
        "The local backend must never submit third-party `target`, `data`, `selector`, `spender`, `recipient`, permit, approval, or bridge calldata directly.",
        "Future design must keep preview intent binding coverage for MetaMask validation handle digest, reviewed preview intent digest, and expiry.",
        "",
      ].join("\n"),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-external-provider-validation-prototype-rejection",
        status: "fail",
      }),
    );
  });

  it("fails when the external security review packet is missing", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      externalSecurityReview: null,
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-external-security-review",
        status: "fail",
      }),
    );
  });

  it("fails when the external security review packet omits review questions", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      externalSecurityReview: [
        "# External Security Review",
        "Preview intent binding and replay protection.",
        "MetaMask Agent Wallet execution boundary.",
        "## Current Red Lines",
        "## Current Residual Risks",
        "",
      ].join("\n"),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-external-security-review-questions",
        status: "fail",
      }),
    );
  });

  it("fails when the external security review packet omits native read-only boundary coverage", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      externalSecurityReview: [
        "# External Security Review",
        "Evidence map for high-risk boundaries:",
        "Preview intent binding and replay protection.",
        "MetaMask Agent Wallet execution boundary.",
        "## Review Questions",
        "## Current Red Lines",
        "## Current Residual Risks",
        "",
      ].join("\n"),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-external-security-review-native-read-only-boundary",
        status: "fail",
      }),
    );
  });

  it("fails when the external security review packet omits live readiness evidence", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      externalSecurityReview: [
        "# External Security Review",
        "Evidence map for high-risk boundaries:",
        "Preview intent binding and replay protection.",
        "MetaMask Agent Wallet execution boundary.",
        "Native read-only host text boundary.",
        "## Review Questions",
        "## Current Red Lines",
        "## Current Residual Risks",
        "",
      ].join("\n"),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-external-security-review-live-readiness-evidence",
        status: "fail",
      }),
    );
  });

  it("fails when the external security review packet omits chain audit recovery evidence", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      externalSecurityReview: [
        "# External Security Review",
        "Evidence map for high-risk boundaries:",
        "Preview intent binding and replay protection.",
        "MetaMask Agent Wallet execution boundary.",
        "Native read-only host text boundary.",
        "Live readiness nextAction and storage blocker evidence.",
        "## Review Questions",
        "## Current Red Lines",
        "## Current Residual Risks",
        "",
      ].join("\n"),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-external-security-review-chain-audit-recovery",
        status: "fail",
      }),
    );
  });

  it("fails when the security review report omits chain audit recovery outcome", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityReviewReport: "# Security review\n",
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-security-review-report-chain-audit-recovery",
        status: "fail",
      }),
    );
  });

  it("fails when the external review reintroduces an old Agent Wallet v6 claim", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      externalSecurityReview: `${baseExternalSecurityReview()}Agent Wallet v6 is the executable contract.\n`,
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-external-security-review-agent-wallet-boundary",
        status: "fail",
      }),
    );
  });

  it("fails when the security report turns green release checks into production proof", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityReviewReport: `${baseSecurityReviewReport()}Green release checks establish production readiness.\n`,
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-security-review-report-chain-audit-recovery",
        status: "fail",
      }),
    );
  });

  it("fails when the demo script omits the screenshot checklist", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      demoScript: [
        "# Demo Script",
        "## Presentation Flow",
        "## Controlled Live Execute Segment",
        "Do not paste private keys, mnemonics, quote IDs, polling IDs, raw calldata, raw CLI output, or `.env` values.",
        "",
      ].join("\n"),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-demo-script-screenshot-checklist",
        status: "fail",
      }),
    );
  });

  it("fails when the demo script omits recommended action UX coverage", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      demoScript: [
        "# Demo Script",
        "## Presentation Flow",
        "## Controlled Live Execute Segment",
        "## Screenshot Checklist",
        "Do not paste private keys, mnemonics, quote IDs, polling IDs, raw calldata, raw CLI output, or `.env` values.",
        "",
      ].join("\n"),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-demo-script-recommended-action-ux",
        status: "fail",
      }),
    );
  });

  it("fails when the quote-only demo restores a controlled live-execute segment", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      demoScript: `${baseDemoScript()}## Controlled Live Execute Segment\nRun npm.cmd run e2e:live-execute.\n`,
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-demo-script-live-execute",
        status: "fail",
      }),
    );
  });

  it("fails when the README stops presenting the app as an existing-wallet BYOK implementation", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      productPlan: "# Plan\nExternal sweeping bot.\n",
      productSpec: "# Spec\nExternal service performs swaps.\n",
      readme: "# Sweep\nA backend bot for dust swaps.\n",
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "doc-readme-byok-existing-wallet",
          status: "fail",
        }),
      ]),
    );
  });

  it("fails if .env.example preselects a route or exposes a wallet private-key slot", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      envExample: [
        "SWEEP_DUST_SOURCE_CHAINS=all",
        "SWEEP_DUST_DESTINATION_CHAIN=59144",
        "SWEEP_DUST_DESTINATION_SYMBOL=ETH",
        "SWEEP_DUST_TEST_WALLET_PRIVATE_KEY=",
        "SWEEP_DUST_REQUIRE_SIGNED_TOKEN_REGISTRY_FOR_EXECUTE=true",
      ].join("\n"),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "env-example-explicit-route-no-wallet-secret",
        status: "fail",
      }),
    );
  });

  it("fails when the external security review packet omits active-wallet binding evidence", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      externalSecurityReview: [
        "# External Security Review",
        "Evidence map for high-risk boundaries:",
        "Preview intent binding and replay protection.",
        "MetaMask Agent Wallet execution boundary.",
        "Native read-only host text boundary.",
        "Live readiness nextAction and storage blocker evidence.",
        "Supported-chain audit and Agent Wallet profile recovery.",
        "## Review Questions",
        "## Current Red Lines",
        "## Current Residual Risks",
        "",
      ].join("\n"),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-external-security-review-active-wallet-binding",
        status: "fail",
      }),
    );
  });

  it("fails when an unreviewed file is added to the installable Skill tree", () => {
    const rootDir = createAuditRoot(requiredScripts);
    writeFileSync(join(rootDir, "skills", "sweep-dust", "install.js"), "export {};\n", "utf8");

    const report = buildSecurityAuditReport({ rootDir, generatedAtUnixSeconds: 112 });

    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "skill-package-source-allowlist",
      status: "fail",
    }));
  });

  it("fails when installable Skill docs depend on operator-only shell commands", () => {
    const rootDir = createAuditRoot(requiredScripts);
    writeFileSync(
      join(rootDir, "skills", "sweep-dust", "workflows", "sweep.md"),
      [
        "# Workflow",
        "Run npm.cmd from C:\\test-agent before using this Skill.",
      ].join("\n"),
      "utf8",
    );

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "skill-portable-surface",
      status: "fail",
    }));
  });

  it("fails when installable Skill permissions omit ordinary public-output redactions", () => {
    const rootDir = createAuditRoot(requiredScripts);
    const permissionsPath = join(rootDir, "skills", "sweep-dust", "permissions.json");
    const permissions = JSON.parse(readFileSync(permissionsPath, "utf8")) as {
      publicOutputProhibitions: string[];
    };
    permissions.publicOutputProhibitions = permissions.publicOutputProhibitions.filter(
      (entry) => entry !== "preview-hash",
    );
    writeFileSync(permissionsPath, `${JSON.stringify(permissions, null, 2)}\n`, "utf8");

    const report = buildSecurityAuditReport({ rootDir, generatedAtUnixSeconds: 123 });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "skill-public-output-prohibitions",
      status: "fail",
    }));
  });

  it("fails when the README omits the CLI real-execution boundary", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      readme: baseReadme().replace(
        "Until independently verified execution authority exists, repository HTTP swap submission remains blocked before spawn.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-readme-controlled-cli-execute-boundary",
        status: "fail",
      }),
    );
  });

  it("fails when the README claims unconditional execution or password forwarding", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      readme: `${baseReadme()}The app executes automatically, forwards MM_PASSWORD, and spawns without verified execution authority.\n`,
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-readme-controlled-cli-execute-boundary",
        status: "fail",
      }),
    );
  });

  it("fails when the README omits ordinary-user internal binding redaction", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      readme: baseReadme().replace(
        "Ordinary users do not type wallet addresses, `.env` values, `previewHash`, `tokenRegistryHash`, quote handles, token addresses, calldata, raw diagnostics, or internal Preview/session tokens; the Skill or UI transport retains and submits those bindings internally.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-readme-ordinary-user-no-internal-bindings",
        status: "fail",
      }),
    );
  });

  it("fails when the runtime v3 goal doc reintroduces ordinary public hash output", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      goalRuntimeV3: "# Runtime v3\nPublic output contains only an opaque session token, `previewHash`, `tokenRegistryHash`, expiry, counts, and sanitized summaries.\n",
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-goal-runtime-v3-ordinary-output-no-internal-bindings",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits the external execution boundary", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: `## Current Red Lines
- Do not execute real swaps in automated tests.
- Do not run \`e2e:live-execute\` unless the current shell explicitly sets every required \`SWEEP_DUST_LIVE_EXECUTE_*\` guard, including the expected wallet, reviewed Preview and registry hashes, consent, route, and bounded caps.
- Controlled live execute matrix checks storage-hardening blockers directly before reading the Agent Wallet address, quoting, or executing; it does not rely only on doctor, CLI preflight, or HTTP preflight.
- Controlled live execute fails closed before quoting or executing when the active Agent Wallet address is unavailable or does not exactly match \`SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET\`.
- Every Agent Wallet quote submission re-reads the active wallet address; an unavailable or changed address stops that and all remaining submissions before \`executeQuote\`.
- \`doctor\` CLI and the authenticated local HTTP endpoint run the same bounded version, auth-status, init-status, and active-EVM-wallet probes; failures expose only bounded categories and recovery actions, never raw CLI output or wallet addresses.
- Do not enable Relay/Jumper/Bungee execution until calldata validation and MetaMask-approved execution policy are designed.
- Do not treat Agent Wallet CLI text parsing as a permanent production contract.
- Do not expose the local HTTP API beyond localhost.
- Do not skip Preview and preflight before a real job.
- Do not add tokens to the registry without a curation process and a signed registry update.
- Relay and Jumper/LI.FI are quote-only comparison providers.
`,
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-red-line-no-external-execution",
        status: "fail",
      }),
    );
  });

  it("fails when the runbook does not document native gas top-up before execute", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      windowsRunbook: "# Windows\nNative gas failures are classified as insufficient_native_gas.\n",
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-windows-runbook-native-gas-top-up",
        status: "fail",
      }),
    );
  });

  it("fails when the runbook omits chain audit profile recovery instructions", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      windowsRunbook: "# Windows\nNative gas top-up bridges source-chain gas before execute.\n",
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-windows-runbook-chain-audit-profile-recovery",
        status: "fail",
      }),
    );
  });

  it("fails when the runbook omits serialized release pipeline instructions", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      windowsRunbook: [
        "# Windows",
        "Native gas top-up bridges source-chain gas before execute.",
        "`chains:audit` `refresh-agent-wallet-profile` means re-authenticate or reinitialize the local Agent Wallet profile, then rerun `doctor` and `chains:audit` without printing raw Agent Wallet diagnostics.",
        "",
      ].join("\n"),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-windows-runbook-serialized-release-pipeline",
        status: "fail",
      }),
    );
  });

  it("fails when the Windows runbook includes a path from a specific workspace", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      windowsRunbook: [
        "# Windows",
        "Native gas top-up bridges source-chain gas before execute.",
        "`chains:audit` `refresh-agent-wallet-profile` means re-authenticate or reinitialize the local Agent Wallet profile, then rerun `doctor` and `chains:audit` without printing raw Agent Wallet diagnostics.",
        "Do not run `release:check`, `release:bundle`, or `release:verify-bundle` in parallel with `build`, because `build` cleans and rewrites compiled output under `dist`.",
        "Run D:\\npm.cmd run doctor.",
        "",
      ].join("\n"),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-windows-runbook-portable-paths",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits chain audit recovery redaction coverage", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- `chains:audit` Agent Wallet discovery failures return `nextAction: refresh-agent-wallet-profile` with bounded command args and exit code only, without raw stdout, stderr, wallet diagnostics, addresses, quote ids, polling ids, or secrets.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-chain-surface-audit-failure-recovery",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits chain audit native fallback split coverage", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- `chains:audit` separates Agent Wallet ERC-20 discovery from native-balance discovery: Avalanche and Celo remain Agent Wallet ERC-20 discovery chains, while their native balances are reported under RPC native fallback chain ids `[43114, 42220]`.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-chain-surface-audit-native-fallback-split",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits unsafe safety-feed reason rejection coverage", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Safety feed and simulation feed explicit reason text rejects credential-shaped or execution-id-shaped diagnostics before those reasons can reach preview, audit, or UI surfaces.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-token-feed-reason-redaction",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits Agent Wallet parse-shape key redaction coverage", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Agent Wallet parse-shape diagnostics collapse execution-shaped field names such as quote IDs, polling IDs, token addresses, calldata, provider requests, transaction requests, transaction hashes, spenders, recipients, and user-operation payloads into a bounded `unsafe-payload-key` bucket before public diagnostics or aggregate blocker details can include them.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-agent-wallet-parse-shape-key-redaction",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits compound parse-shape key redaction coverage", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Live-readonly and Skill Advanced/operator parse-shape summaries also sanitize compound `object.keys.*` buckets segment by segment, so mixed safe and execution-shaped field labels cannot expose quote IDs or calldata-shaped names.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-agent-wallet-compound-parse-shape-key-redaction",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits live-readonly summary-only session redaction", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Live-readonly `--summary-only` output is a user-facing aggregate Preview only: it omits internal/public Preview session tokens, preview hashes, registry hashes, quote IDs, token addresses, calldata, raw diagnostics, wallet diagnostics, and raw route rows even when the full read-only report contains them.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-live-readonly-summary-only-session-redaction",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits large-wallet Skill Preview cap coverage", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Large-wallet Skill Preview keeps ordinary `summary` aggregate-only and caps Advanced/operator selected and blocked asset samples with omitted counts; token addresses, quote IDs, calldata, raw diagnostics, preview hashes, token registry hashes, and Preview session tokens stay out of summary, consent, and capped asset rows.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-skill-large-wallet-preview-cap",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits insufficient native gas top-up retry coverage", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Insufficient native gas quote failures for curated executable dust trigger a bounded native gas top-up quote and one dust quote retry before the token is skipped.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-insufficient-native-gas-top-up-retry",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits fee-aware native gas top-up funding coverage", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Native gas top-up funding selection accounts for cumulative accepted top-up value plus quoted route fees before accepting a funding chain, falls back or skips instead of draining the funding chain below its native reserve, and does not collect native surplus from chains already funding gas top-ups in the same plan.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-native-gas-top-up-fee-aware-funding",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits post top-up native reserve readiness coverage", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- After a native gas top-up quote completes, executor polls the target-chain native reserve before submitting the dependent dust quote, records source chain, target chain, attempt count, and delay in sanitized audit metadata, and pauses only after the bounded wait is exhausted.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-post-top-up-native-readiness",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits native gas top-up not-ready recovery guidance", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Failed jobs with `native_gas_top_up_not_ready` tell the operator to inspect audit, wait for target-chain native gas, rerun Preview, and start a new job instead of recovering through MFA.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-native-gas-top-up-not-ready-recovery",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits public execute guidance redaction coverage", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Public synchronous execute summaries may expose only whitelisted recovery guidance for `native_gas_top_up_not_ready` and still omit raw execution errors.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-public-execute-guidance-redacts-errors",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits native route execution preflight invariants", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Executor preflight rejects gas top-ups whose target is not a selected source chain, native surplus bridges whose destination is not the final policy chain, and recomputed per-operation fee cap violations before calling executeQuote.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-native-route-execution-preflight",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits reviewed preview hash enforcement before execute scanning", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Execute mode requires a reviewed preview hash before scanning, quoting, creating a job, or calling Agent Wallet execution.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-execute-reviewed-preview-hash-required",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits skipped diagnostic code preview hash binding", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Reviewed preview hash binds skipped-route diagnostic codes, so a policy/no-quote/risk explanation category change requires a fresh preview approval.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-preview-hash-skipped-diagnostics",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits skipped diagnostic machine-code precedence", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Skipped-route diagnostics prefer bounded machine `diagnosticCode` fields; sanitized human reason text is a legacy fallback and cannot override the machine code.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-skipped-diagnostic-machine-precedence",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits execute token registry hash matching", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Execute mode rejects a bound token registry hash that differs from the signed registry metadata before scanning, quoting, creating a job, or calling Agent Wallet execution.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-execute-token-registry-hash-match-required",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits release registry signature metadata checking", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- `release:check` fails when detached registry signature metadata does not match the current shipped registry SHA-256 and byte length, even before optional public-key verification.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-token-registry-release-signature-metadata",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits per-submission wallet binding", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Every Agent Wallet quote submission re-reads the active wallet address; an unavailable or changed address stops that and all remaining submissions before `executeQuote`.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-live-execute-per-submission-wallet-binding",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits native network fee USD cap binding", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Native-paid Agent Wallet 8.0.0 quotes require a conservative `networkFee.usd` estimate derived from current source-chain native balance valuation before becoming executable; missing price evidence blocks the route, Preview includes that estimate in `estimatedFeesUsd`, and execute recomputes it against the reviewed per-operation fee cap before every submission.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-native-network-fee-usd-cap",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits gasless fee-token repricing", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Gas-included Agent Wallet 8.0.0 source-token service and relay fees bind raw amounts and opaque asset identities into Preview; execute reprices them from the fresh raw balance and current USD valuation with upward rounding, and identity, price, or per-operation fee-cap drift makes zero `executeQuote` calls.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-gasless-fee-token-repricing",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits the positive net-benefit invariant", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Ordinary CLI, HTTP, and UI flows default to profitability-first (`allowUneconomicSwaps=false`) so strictly positive net USD is required while quote, positive gross output, risk, slippage, per-operation fee cap, native reserve/outflow, route, and fresh-balance guards still pass. Explicit `allowUneconomicSwaps=true` opts into zero-net cleanup admission, and either value is Preview/consent/execute bound.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-positive-net-benefit-required",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits detached release bundle signing", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- `release:sign-bundle` signs exact verified `release-manifest.json` bytes with Ed25519 into a deterministic detached artifact outside the bundle; `release:verify-signature` rechecks bundle integrity and rejects wrong keys, changed manifests, malformed artifacts, and in-bundle signature paths.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-release-bundle-detached-signature",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits executable quote route binding", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Executable MetaMask Agent Wallet quotes must match the requested source/destination chain, source/destination symbol, and human amount before quote IDs can enter an executable plan.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-executable-agent-wallet-quote-route-binding",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits native raw amount binding", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Native route executable quotes must match both the reviewed human amount and its 18-decimal raw amount before executeQuote is called.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-native-route-raw-amount-binding",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits HTTP/UI hard USD ceilings", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- HTTP/UI sweep settings enforce hard USD ceilings before preview, job creation, or execute: minimum dust at 100 USD, maximum dust per token at 1,000 USD, native minimum bridge and destination native target at 100 USD, and per-operation fee plus native gas reserve at 25 USD. New ordinary clients do not send or display an aggregate total cap.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-http-ui-hard-usd-ceilings",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits destination native symbol binding", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Destination symbols must match the selected destination chain native token before preview, job creation, or execute; supported native symbols include ETH, POL, BNB, AVAX, and CELO.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-destination-native-symbol-binding",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits preview native settings review", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Preview responses bind selected dust value, maximum total outflow, per-operation fee cap, aggregate Agent Wallet route fees, disabled zero Sweep Dust service fee, slippage, native gas reserve, native minimum bridge, destination native target, and native sweep percent. The ordinary UI explicitly shows maximum total outflow and `Sweep Dust service fee: Disabled (0 bps; 0 USD cap)`; any fee-policy drift is labeled unsafe. When every executable 8.0.0 step has complete gas economics, the main UI separates MetaMask service fees from remaining gas/network/route/bridge fees; incomplete evidence falls back to an honest aggregate-only total. The fixed execution provider remains hidden from the ordinary flow.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-preview-native-settings-review",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits preview operator explanations", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Preview UI explains skipped-route reasons, bounded machine-readable skipped diagnostic codes, native gas top-up purpose, and when policy or route changes require a fresh approval.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-preview-operator-explanations",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits contract skipped diagnostic schema coverage", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Machine-readable `/contract` schema requires bounded `preview.skipped[].diagnosticCode` enum values for MetaMask Extension/native UI handoff.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-contract-skipped-diagnostic-schema",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits MetaMask Extension intent contract coverage", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- The API contract exposes a MetaMask Extension Dust Sweep Intent schema that binds source chains, destination, dust thresholds, native gas reserve, per-operation fee cap, slippage cap, policy scope, Guard Mode policy, preview intent, skipped diagnostic codes, fresh-approval triggers, and the MetaMask Agent Wallet execution boundary.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-metamask-extension-intent-contract",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits native quote and execute binding coverage", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Native MetaMask quote handles must echo reviewed route, slippage, expected raw output, minimum raw output, and fee USD fields, and native execute calls require reviewed preview, registry, policy expiry, chain scope, native gas reserve, cap, and slippage metadata before the host receives a quote handle for execution.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-native-quote-execute-binding",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits Extension host execution prohibitions", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Machine-readable `hostExecutionProhibitions` in the Extension intent contract forbids raw calldata, raw transaction requests, provider requests, signing methods, approval payloads, third-party router payloads, quote IDs as preview data, secret material, raw provider diagnostics, and execution-provider fallback from crossing into the local app boundary.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-extension-host-execution-prohibitions",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits token simulation safety feed coverage", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Token safety feed simulation verdicts can downgrade curated tokens for malicious-transfer, approval-expanding, honeypot, fee-on-transfer, blacklist, privileged-owner, paused, frozen, proxy-upgrade-risk, rebasing balance behavior, mutable token supply, owner-mint, mutable fee/trading controls, tax, and sellability behavior before quote creation.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-token-simulation-safety-feed",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits bounded token simulation trace feed coverage", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Token simulation trace feeds accept only bounded transfer/approval/sell/state result fields, including drain-on-transfer, transfer/approval/sell native-balance drain, transfer-triggered external calls, unexpected external call targets, transfer/sell supply mutation, unexpected recipient/spender, unchanged transfer recipient balance, transfer sender/recipient blacklisting, approval/sell blacklist side effects, transfer/sell max-amount limits, sender/recipient loss bps, approval-triggered external calls, approval balance mutation, allowance mismatch, nonzero allowance reset requirements, permit-only approval requirements, unlimited approval, non-revocable approval, buy-succeeds-sell-fails honeypot, no sell output, unchanged sell output balance, unexpected sell output token, unexpected sell output recipient, sell input drain beyond requested amount, whitelist-only sell, blocked DEX router/pair/aggregator route, unavailable sell liquidity, sell shortfall/tax, blacklist, paused/frozen, trading-disabled, transfer-restricted, sanctions-risk, rebasing balance behavior, mutable token supply, mutable fee controls, mutable trading rules, proxy, hidden owner, owner-mint, and privileged owner signals; reject calldata/provider payload fields; and convert simulator evidence into non-executable risk downgrades before quote creation.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-token-simulation-trace-feed",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits contradictory simulation precedence coverage", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Unsafe simulation verdicts take precedence over contradictory safe feed labels and cannot be overridden into executable routes.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-token-simulation-overrides-safe-label",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits token safety feed explicit disablement coverage", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Optional local token safety evidence and the pinned official GoPlus endpoint can downgrade curated-safe tokens to non-executable risk levels; arbitrary remote safety-feed URLs are rejected by native production transport and cannot become trust roots.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-token-safety-feed-explicit-disablement",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits GoPlus hard-block and complete-evidence coverage", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Optional GoPlus token security checks hard-block honeypot/cannot-sell, blacklist, proxy, owner-control, owner-mint, mutable fee/blacklist, tax-above-policy, paused/frozen, and sanctions signals. Benign missing/omitted coverage may remain warning-tier `AUTO_ELIGIBLE` but cannot bypass quote/simulation or execute gates.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-goplus-token-safety-coverage",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits adaptive security evidence fallback limits", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Local, built-in Honeypot.is, or HTTPS adaptive admission security evidence is used only when GoPlus omits a candidate or the GoPlus provider response is unavailable, rejects execution-shaped fields, sends only chain id and token address with explicit external lookup consent, and cannot override unsafe GoPlus, safety-feed, policy, quote, or execution guards. The built-in simulation is enabled by default once that consent exists and can be explicitly disabled by an operator.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-adaptive-security-evidence-fallback",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits adaptive metadata decimals consent boundaries", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Adaptive admission external lookup consent can also enable token-address-only GeckoTerminal decimals lookup for ERC-20 metadata resolution; it must not send wallet addresses, balances, calldata, quote ids, polling ids, or execution payloads.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-adaptive-metadata-decimals-consent",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits extra ERC-20 metadata RPC fallback boundaries", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Extra per-chain read-only ERC-20 metadata RPC fallbacks must use HTTPS URLs without credentials, query, or fragment, remain limited to read-only decimals and `balanceOf` calls, and disable contract-controlled CCIP Read/offchain HTTP resolution.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-extra-erc20-metadata-rpc-fallback-boundary",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits complete curation security coverage", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- `curation:positive-evidence` normalizes local provider evidence into bounded positive evidence only when metadata matches the draft, liquidity is positive, sellability is true, tax is within policy, every required security field has explicit positive coverage, and honeypot, blacklist, pause/freeze, proxy, owner-risk, and sanctions flags are false.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-curation-positive-evidence-boundary",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits complete native gateway coverage", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- The native MetaMask Agent Wallet adapter requires the complete typed quote-handle gateway surface before calling any host method.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-native-agent-wallet-complete-gateway",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits native read-only output rejection", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- The native MetaMask Agent Wallet adapter rejects unsafe or oversized read-only host text from auth status, wallet initialization status, balance scans, and swap status before it can enter preflight, scanner, UI, logs, or API responses.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-native-agent-wallet-read-only-output-rejection",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits executor terminal-success completion semantics", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Executor completion requires a follow-up terminal-success swap status after Agent Wallet submission; `awaiting_mfa`, `pending`, `broadcasted`, and `approved` requests remain non-success states and cannot emit a completed execution result.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-executor-terminal-success-required",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits storage hardening inventory coverage", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Doctor storage hardening reports active atomic state encryption state, atomic backup encryption state, corrupt artifact count, SQLite WAL/SHM/rollback/master-journal/sidecar lock/index/corrupt metadata presence or counts, and legacy JSONL artifact states without returning file contents.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-storage-hardening-inventory",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits real execute storage encryption coverage", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Real execute preflight and HTTP/CLI execute paths require `SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY` so SQLite job/audit payloads are encrypted before live swaps.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-real-execute-storage-encryption-required",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits storage maintenance migration boundaries", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- `storage:migrate` dry-runs by default, encrypts readable plaintext active atomic state, atomic backups, and legacy JSONL job/audit lines in place, requires `--checkpoint-sqlite` before requesting `PRAGMA wal_checkpoint(TRUNCATE)` for SQLite WAL/SHM metadata, and blocks rollback/master-journal, SQLite sidecar lock/index metadata, and corrupt SQLite artifacts for manual review without reading or deleting it.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-storage-maintenance-migration",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits orphaned SQLite WAL/SHM execution blockers", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Execute preflight and real execute block on readable plaintext active atomic state, atomic backups, or legacy JSONL artifacts, unreadable storage artifacts, persistent atomic locks, corrupt atomic artifacts, SQLite rollback/master-journal metadata, orphaned SQLite WAL/SHM metadata without the configured database file, SQLite sidecar lock/index metadata, and corrupt SQLite storage artifacts; SQLite WAL/SHM metadata beside an existing database remains diagnostic/checkpoint-only.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-storage-execute-rollback-journal-blocker",
        status: "fail",
      }),
    );
  });

  it("fails when the security checklist omits job diagnostics response redaction", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      securityChecklist: baseSecurityChecklist().replace(
        "- Job read and diagnostics endpoints expose compact recovery state and wallet execution identifier counts/booleans instead of wallet address, route settings, registry hash, raw quote IDs, polling IDs, transaction hashes, or error arrays.\n",
        "",
      ),
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-job-diagnostics-response-redaction",
        status: "fail",
      }),
    );
  });

  it("passes when the security checklist documents native route execution preflight invariants", () => {
    const rootDir = createAuditRoot(requiredScripts);

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(true);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "doc-native-route-execution-preflight",
        status: "pass",
      }),
    );
  });

  it("fails when source code interpolates Agent Wallet ids into user-facing text", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      sourceFiles: {
        "src/executor.ts": "statusStore.addEvent(id, 'executing', `Executing swap quote ${quoteId}`, {});\n",
      },
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "source-no-agent-wallet-id-public-interpolation",
        status: "fail",
        message: expect.stringContaining("src/executor.ts"),
      }),
    );
  });

  it("allows internal Agent Wallet id metadata without public interpolation", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      sourceFiles: {
        "src/executor.ts": "statusStore.addEvent(id, 'executing', 'Executing swap quote', { quoteId });\n",
      },
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(true);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "source-no-agent-wallet-id-public-interpolation",
        status: "pass",
      }),
    );
  });

  it("fails when source code string-coerces formatted CLI error objects", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      sourceFiles: {
        "src/failingCli.ts": "process.stdout.write(`${formatCliError(error)}\\n`);\n",
      },
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "source-no-cli-error-object-coercion",
        status: "fail",
        message: expect.stringContaining("src/failingCli.ts"),
      }),
    );
  });

  it("fails when source guards fall back to hidden single-destination sweep mode", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      sourceFiles: {
        "src/policy/policyBuilder.ts": "const sweepMode = request.sweepMode ?? \"single-destination\";\n",
      },
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "source-no-hidden-sweep-mode-fallback",
        status: "fail",
        message: expect.stringContaining("src/policy/policyBuilder.ts"),
      }),
    );
  });

  it("fails when source guards use single-quoted hidden sweep mode fallback", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      sourceFiles: {
        "src/cli/doctor.ts": "const sweepMode = env['SWEEP_DUST_SWEEP_MODE']?.trim() || 'single-destination';\n",
      },
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "source-no-hidden-sweep-mode-fallback",
        status: "fail",
        message: expect.stringContaining("src/cli/doctor.ts"),
      }),
    );
  });

  it("fails when planner destination coverage drops all-supported explicit destination tests", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      sourceFiles: {
        "tests/planner.test.ts": [
          "it('keeps all-supported per-chain-native groups local to each source chain', () => {});",
          "it('rejects single-destination planning without an explicit destination chain', () => {});",
          "",
        ].join("\n"),
      },
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "source-planner-destination-coverage",
        status: "fail",
        message: expect.stringContaining("tests/planner.test.ts"),
      }),
    );
  });

  it("fails when controlled live-execute summaries expose Preview binding hashes", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      sourceFiles: {
        "src/cli/liveExecuteMatrix.ts": [
          "export function runSingle() {",
          "  return {",
          "    summary: {",
          "      mode: \"execute\",",
          "      previewHash: reviewedPreviewHash,",
          "      tokenRegistryHash: loadedRegistry.metadata.sha256,",
          "      previewBindingVerified: true,",
          "      tokenRegistryBindingVerified: true,",
          "    },",
          "  };",
          "}",
          "export function runSequential() {",
          "  return {",
          "    summary: {",
          "      mode: \"execute\",",
          "      previewHashesByChain,",
          "      previewBindingVerified: true,",
          "      previewBindingChainCount: previewHashesByChain.size,",
          "      tokenRegistryBindingVerified: true,",
          "    },",
          "  };",
          "}",
          "",
        ].join("\n"),
      },
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "source-live-execute-summary-redacts-binding-hashes",
        status: "fail",
      }),
    );
  });

  it("fails when compact live-execute preflight exposes binding hash values", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      sourceFiles: {
        "src/liveExecuteMatrix.ts": [
          "export function formatLiveExecutePreflightSummaryOnlyReport(report) {",
          "  return {",
          "    route: { sourceChainCount: report.route.sourceChainIds.length },",
          "    capCount: Object.keys(report.caps).length,",
          "    bindingChecks: {",
          "      previewHashPresent: true,",
          "      tokenRegistryHashPresent: true,",
          "      previewHashValue: report.hashes?.previewHash,",
          "      tokenRegistryHashValue: report.hashes?.tokenRegistryHash,",
          "    },",
          "    live: { blockerCount: 0, warningCount: 0 },",
          "  };",
          "}",
          "",
          "function safePreflightExecutionSettings() { return {}; }",
        ].join("\n"),
      },
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "source-live-execute-summary-redacts-binding-hashes",
        status: "fail",
      }),
    );
  });

  it.each([
    [
      "controlled live execute",
      "src/cli/liveExecuteMatrix.ts",
      () => baseLiveExecuteMatrixSource().replace("lease.bindAgentWallet(agentWallet)", "agentWallet"),
    ],
    [
      "Skill execute",
      "src/skills/skillRuntimeCli.ts",
      () => baseSkillRuntimeCliSource().replace(
        "agentWallet: executionLease.bindAgentWallet(agentWallet)",
        "agentWallet",
      ),
    ],
    [
      "synchronous HTTP execute",
      "src/server/httpServer.ts",
      () => baseHttpServerSource().replace("execution_lease_unsupported", "missing_execution_lease"),
    ],
  ])("fails when %s bypasses its execution lease", (_name, path, unsafeSource) => {
    const rootDir = createAuditRoot(requiredScripts, {
      sourceFiles: { [path]: unsafeSource() },
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "source-execute-entrypoints-require-lease",
        status: "fail",
      }),
    );
  });

  it("fails when public execution artifacts expose raw final destination amounts", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      sourceFiles: {
        "src/output/executionPresenter.ts": [
          "export interface PublicSweepExecutionResult {",
          "  finalDestinationAmountRaw?: bigint;",
          "}",
          "export function publicSweepExecutionResult(result) {",
          "  return { finalDestinationAmountRaw: result.finalDestinationAmountRaw };",
          "}",
          "",
        ].join("\n"),
        "src/server/apiContract.ts": [
          "export const apiContract = {",
          "  schemas: { publicSweepExecutionResult: { properties: { finalDestinationAmountRaw: { type: \"string\" } } } },",
          "};",
          "",
        ].join("\n"),
      },
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "source-public-execution-final-amount-redaction",
        status: "fail",
        message: expect.stringContaining("finalDestinationAmountRaw"),
      }),
    );
  });

  it("fails when live-readonly progress JSONL spreads raw progress events", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      sourceFiles: {
        "src/liveReadonlyMatrix.ts": [
          "export function main(event) {",
          "  process.stderr.write(`${JSON.stringify({ type: \"live_readonly_progress\", ...event })}\\n`);",
          "}",
          "",
        ].join("\n"),
      },
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "source-live-readonly-progress-jsonl-allowlist",
        status: "fail",
      }),
    );
  });

  it("fails when ordinary web Preview renders raw skipped reasons", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      sourceFiles: {
        "src/server/webAssets.ts": [
          "function renderPreview(preview) {",
          "  const skippedRows = preview.skipped.map((item) => escapeHtml(item.reason));",
          "  return skippedRows.join(\"\");",
          "}",
          "function skippedAssetStatusLabel(item) {",
          "  return \"unavailable\";",
          "}",
          "",
        ].join("\n"),
      },
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "source-web-preview-no-raw-skipped-reason",
        status: "fail",
      }),
    );
  });

  it("fails when the safe Preview summary wrapper exposes raw expected-result text", () => {
    const rootDir = createAuditRoot(requiredScripts);
    writeFileSync(
      join(rootDir, "scripts", "safe-preview-summary.mjs"),
      [
        "function buildSafeSummary(parsed) {",
        "  return {",
        "    ok: true,",
        "    expectedResult: parsed.summary?.expectedResult,",
        "    expectedResultPresent: typeof parsed.summary?.expectedResult === \"string\",",
        "    estimatedFeeTotalUsd: safeDecimalString(parsed.summary?.fees?.estimatedTotalUsd),",
        "    maxFeePerOperationUsd: safeDecimalString(parsed.summary?.fees?.maxAllowedPerOperationUsd),",
        "    sweepDustServiceFeeUsd: safeDecimalString(parsed.summary?.fees?.sweepDustServiceFeeUsd),",
        "  };",
        "}",
        "",
        "function safeDecimalString(value) { return value; }",
        "",
      ].join("\n"),
      "utf8",
    );

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "source-safe-preview-summary-whitelist",
        status: "fail",
      }),
    );
  });

  it("fails when the safe Preview summary wrapper passes through raw blocker diagnostics", () => {
    const rootDir = createAuditRoot(requiredScripts);
    writeFileSync(
      join(rootDir, "scripts", "safe-preview-summary.mjs"),
      [
        "function buildSafeSummary(parsed) {",
        "  return {",
        "    ok: true,",
        "    expectedResultPresent: typeof parsed.summary?.expectedResult === \"string\",",
        "    estimatedFeeTotalUsd: safeDecimalString(parsed.summary?.fees?.estimatedTotalUsd),",
        "    maxFeePerOperationUsd: safeDecimalString(parsed.summary?.fees?.maxAllowedPerOperationUsd),",
        "    sweepDustServiceFeeUsd: safeDecimalString(parsed.summary?.fees?.sweepDustServiceFeeUsd),",
        "    blockedDiagnosticDetails: parsed.summary?.blockedDiagnosticDetails,",
        "    blockedReasonGroups: parsed.summary?.blockedReasonGroups,",
        "  };",
        "}",
        "",
        "function safeDecimalString(value) { return value; }",
        "",
      ].join("\n"),
      "utf8",
    );

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "source-safe-preview-summary-whitelist",
        status: "fail",
      }),
    );
  });

  it("fails when Preview token selection no longer invalidates the retained Preview", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      sourceFiles: {
        "src/server/httpServer.ts": [
          "function applyPreviewTokenSelection(parsed, context) {",
          "  const selection = runtimeState(context).previewTokenSelections.resolveWithMetadata({});",
          "  if (selection.invalidatesRetainedPreviewKey) {",
          "    parsed.settings = { ...parsed.settings, includeTokens: selection.filters };",
          "  }",
          "}",
          "",
          "function createPreviewTokenSelection(parsed, result, context, previewIntent, clientPreviewIntentToken = previewIntent.token) {",
          "  return runtimeState(context).previewTokenSelections.create({",
          "    invalidatesRetainedPreviewKey: previewIntentTokenHash(clientPreviewIntentToken),",
          "  });",
          "}",
          "",
          "function cloneSweepPipelineSettings() { return {}; }",
        ].join("\n"),
      },
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "source-preview-token-selection-invalidates-retained-preview",
      status: "fail",
    }));
  });

  it("fails when the bundled Skill Preview allowlist exposes aggregate total cap input", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      sourceFiles: {
        "src/skills/skillRuntimeCli.ts": [
          "const previewValueArguments = new Set([",
          "  \"--source-chains\",",
          "  \"--max-total-usd\",",
          "]);",
          "",
        ].join("\n"),
      },
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "source-skill-preview-no-aggregate-total-cap",
        status: "fail",
      }),
    );
  });

  it("fails when the bundled Skill Preview allowlist exposes advanced first-attempt slippage", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      sourceFiles: {
        "src/skills/skillRuntimeCli.ts": [
          "const previewValueArguments = new Set([",
          "  \"--source-chains\",",
          "  \"--slippage-percent\",",
          "  \"--max-slippage-percent\",",
          "]);",
          "",
        ].join("\n"),
      },
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "source-skill-preview-no-advanced-slippage-input",
        status: "fail",
      }),
    );
  });

  it("fails when the bundled Skill Preview output exposes advanced first-attempt slippage", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      sourceFiles: {
        "src/skills/sweepDustSkill.ts": [
          "export function buildSkillSweepDustPreviewResult() {",
          "  return {",
          "    summary: { slippagePercent: \"1\", maxSlippagePercent: \"10\" },",
          "    consent: { slippagePercent: \"1\", maxSlippagePercent: \"10\" },",
          "  };",
          "}",
          "export function skillSweepDustDescriptor() { return {}; }",
          "",
        ].join("\n"),
      },
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "source-skill-preview-no-advanced-slippage-output",
        status: "fail",
      }),
    );
  });

  it("fails when ordinary Skill preflight exposes raw Agent Wallet capabilities", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      sourceFiles: {
        "src/skills/skillRuntimeCli.ts": [
          "const previewValueArguments = new Set([",
          "  \"--source-chains\",",
          "]);",
          "export function runSkillRuntimePreflight(agentWalletCapabilities) {",
          "  return { checks: { agentWallet: { capabilities: agentWalletCapabilities } } };",
          "}",
          "",
        ].join("\n"),
      },
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "source-skill-preflight-capability-summary",
        status: "fail",
      }),
    );
  });

  it("fails when ordinary Skill preflight capability summary omits experimental execution boundaries", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      sourceFiles: {
        "src/skills/skillRuntimeCli.ts": [
          "const previewValueArguments = new Set([",
          "  \"--sweep-mode\",",
          "  \"--source-chains\",",
          "]);",
          "export function runSkillRuntimePreflight() {",
          "  return { checks: { agentWallet: { capabilitySummary: {} } } };",
          "}",
          "",
        ].join("\n"),
      },
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "source-skill-preflight-capability-summary",
        status: "fail",
      }),
    );
  });

  it("fails when Agent Wallet quote path enables experimental quote flags", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      sourceFiles: {
        "src/agentWallet/agentWalletAdapter.ts": [
          "export class AgentWalletAdapter {",
          "  async probeControlledExecutionCapability() {",
          "    return {",
          "      smarterSwapRouting: hasCommandCapability('--smart') || hasCommandCapability('--smarter'),",
          "      gaslessSwap: hasCommandCapability('--gasless'),",
          "      atomicMultiTokenBatch: hasCommandCapability('--batch'),",
          "    };",
          "  }",
          "  async quoteSwap(input) {",
          "    const args = ['swap', 'quote', '--all-quotes', '--json'];",
          "    args.push('--gasless');",
          "    args.push('--batch');",
          "    return this.runMmReadOnly(args);",
          "  }",
          "}",
          "",
        ].join("\n"),
      },
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "source-agent-wallet-experimental-quote-flags-disabled",
        status: "fail",
      }),
    );
  });

  it("fails when Agent Wallet resolver reintroduces PATH or workspace discovery", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      sourceFiles: {
        "src/agentWallet/commandRunner.ts": [
          "export function discoverPathMmCliPath() {}",
          "export function resolveCommand() { return '.npm-cache'; }",
          "",
        ].join("\n"),
      },
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "source-agent-wallet-trusted-cli-resolver",
        status: "fail",
      }),
    );
  });

  it("fails when the API contract omits skipped diagnostic codes", () => {
    const rootDir = createAuditRoot(requiredScripts, {
      sourceFiles: {
        "src/server/apiContract.ts": [
          "export const apiContract = {",
          "  schemas: {",
          "    sweepPreviewSkip: {",
          "      required: [\"chainId\", \"token\", \"symbol\", \"code\", \"reason\"],",
          "      properties: { code: { enum: [\"policy\"] } },",
          "    },",
          "  },",
          "};",
          "",
        ].join("\n"),
      },
    });

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "source-api-contract-skipped-diagnostics",
        status: "fail",
      }),
    );
  });

  it("fails when the MetaMask Extension intent omits skipped diagnostic binding", () => {
    const rootDir = createAuditRoot(requiredScripts);
    writeFileSync(
      join(rootDir, "src", "server", "apiContract.ts"),
      [
        "export const apiContract = {",
        "  schemas: {",
        "    metamaskExtensionDustSweepIntent: {",
        "      required: [\"action\", \"mustRequireFreshApprovalWhen\"],",
        "      properties: {",
        "        mustRequireFreshApprovalWhen: { items: { enum: [\"preview-hash-changed\"] } },",
        "      },",
        "    },",
        "    sweepPreviewSkip: {",
        "      required: [\"chainId\", \"token\", \"symbol\", \"code\", \"diagnosticCode\", \"reason\"],",
        "      properties: {",
        "        diagnosticCode: {",
        "          enum: [",
        "            \"risk_not_executable\",",
        "            \"no_quote_insufficient_native_gas\",",
        "            \"no_quote_unavailable\",",
        "            \"not_profitable\",",
        "            \"policy_scope\",",
        "            \"policy_fee_cap\",",
        "            \"policy_native_reserve_protected\",",
        "            \"policy_native_gas_top_up\",",
        "            \"policy_native_gas_top_up_scope\",",
        "            \"policy_native_gas_top_up_quote_unavailable\",",
        "            \"policy_native_gas_top_up_funding_reserve\",",
        "            \"policy_native_gas_top_up_sweep_cap\",",
        "            \"policy_native_gas_top_up_fee_cap\",",
        "            \"policy_native_gas_top_up_route_quality\",",
        "            \"policy_sweep_cap\",",
        "            \"policy_route_quality\",",
        "            \"policy_other\",",
        "            \"execution\",",
        "            \"unsupported_destination_native\",",
        "            \"unsupported\",",
        "          ],",
        "        },",
        "      },",
        "    },",
        "  },",
        "};",
        "",
      ].join("\n"),
      "utf8",
    );

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "source-api-contract-skipped-diagnostics",
        status: "fail",
      }),
    );
  });

  it("passes with compiled runtime output while leaving compiled tests outside the release manifest", () => {
    const rootDir = createAuditRoot(requiredScripts);
    mkdirSync(join(rootDir, "dist", "tests"), { recursive: true });
    writeFileSync(join(rootDir, "dist", "tests", "httpServer.test.js"), "export {};\n", "utf8");

    const report = buildSecurityAuditReport({ rootDir });

    expect(report.ok).toBe(true);
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: "release-manifest-forbidden-paths",
        status: "pass",
      }),
    );
  });

  it("prints a JSON report without leaking local env values", () => {
    const rootDir = createAuditRoot(requiredScripts);
    writeFileSync(join(rootDir, ".env"), "MM_CLI_PATH=C:\\secret\\mm.cmd\n", "utf8");

    const output = runSecurityAuditCli({ argv: ["--root", rootDir], generatedAtUnixSeconds: 222 });
    const parsed = JSON.parse(output) as { ok: boolean; generatedAtUnixSeconds: number };

    expect(parsed).toEqual(expect.objectContaining({ ok: true, generatedAtUnixSeconds: 222 }));
    expect(output).not.toContain("C:\\secret");
  });
});

function testSha512Integrity(fill: number): string {
  return `sha512-${Buffer.alloc(64, fill).toString("base64")}`;
}

function writeSupplyChainDevDependency(
  rootDir: string,
  input: {
    name: string;
    version: string;
    resolved: string;
    integrity: string;
    license: string;
    hasInstallScript?: boolean;
    cpu?: string[];
    reviewed?: boolean;
    reviewedIntegrity?: string;
  },
): void {
  const packageJson = JSON.parse(readFileSync(join(rootDir, "package.json"), "utf8")) as Record<string, unknown>;
  packageJson["devDependencies"] = { [input.name]: input.version };
  writeFileSync(join(rootDir, "package.json"), `${JSON.stringify(packageJson, null, 2)}\n`, "utf8");

  const path = `node_modules/${input.name}`;
  writeFileSync(join(rootDir, "package-lock.json"), `${JSON.stringify({
    name: "sweep",
    version: "0.1.0",
    lockfileVersion: 3,
    packages: {
      "": {
        name: "sweep",
        version: "0.1.0",
        devDependencies: { [input.name]: input.version },
      },
      [path]: {
        version: input.version,
        resolved: input.resolved,
        integrity: input.integrity,
        dev: true,
        license: input.license,
        ...(input.hasInstallScript === undefined ? {} : { hasInstallScript: input.hasInstallScript }),
        ...(input.cpu === undefined ? {} : { cpu: input.cpu }),
      },
    },
  }, null, 2)}\n`, "utf8");

  if (input.reviewed === true || input.reviewedIntegrity !== undefined) {
    writeFileSync(
      join(rootDir, "config", "package-lock-native-allowlist.json"),
      `${JSON.stringify({
        schemaVersion: 1,
        reviewedPackages: [{
          path,
          version: input.version,
          integrity: input.reviewedIntegrity ?? input.integrity,
        }],
      }, null, 2)}\n`,
      "utf8",
    );
  }
}

function createAuditRoot(
  scripts: Record<string, string>,
  options: {
    envExample?: string;
    productPlan?: string;
    productSpec?: string;
    readme?: string;
    securityChecklist?: string;
    demoScript?: string | null;
    externalSecurityReview?: string | null;
    externalProviderValidation?: string | null;
    tokenRegistryGovernance?: string | null;
    tokenRegistry?: string;
    sourceFiles?: Record<string, string>;
    securityReviewReport?: string;
    windowsRunbook?: string;
    serviceFeeDesign?: string;
    goalRuntimeV3?: string;
    quoteProbeSource?: string;
  } = {},
): string {
  const rootDir = mkdtempSync(join(tmpdir(), "sweep-security-audit-"));
  writeFileSync(
    join(rootDir, "package.json"),
    JSON.stringify({ name: "sweep", version: "0.1.0", scripts }, null, 2),
    "utf8",
  );
  writeFileSync(join(rootDir, "package-lock.json"), JSON.stringify({
    name: "sweep",
    version: "0.1.0",
    lockfileVersion: 3,
    packages: {
      "": { name: "sweep", version: "0.1.0" },
    },
  }, null, 2), "utf8");
  writeFileSync(join(rootDir, "tsconfig.json"), "{}\n", "utf8");
  writeFileSync(join(rootDir, "README.md"), options.readme ?? baseReadme(), "utf8");
  writeFileSync(
    join(rootDir, ".env.example"),
    options.envExample ?? "MM_CLI_PATH=\nSWEEP_DUST_REQUIRE_SIGNED_TOKEN_REGISTRY_FOR_EXECUTE=true\n",
    "utf8",
  );

  mkdirSync(join(rootDir, "src"));
  writeFileSync(join(rootDir, "src", "index.ts"), "export {};\n", "utf8");
  writeFileSync(join(rootDir, "src", "securityAudit.ts"), "export {};\n", "utf8");
  writeFileSync(join(rootDir, "src", "liveReadonlyMatrix.ts"), baseLiveReadonlyMatrixEntrypointSource(), "utf8");
  writeFileSync(join(rootDir, "src", "liveExecuteMatrix.ts"), baseLiveExecuteMatrixEntrypointSource(), "utf8");
  mkdirSync(join(rootDir, "src", "agentWallet"), { recursive: true });
  writeFileSync(join(rootDir, "src", "agentWallet", "agentWalletAdapter.ts"), baseAgentWalletAdapterSource(), "utf8");
  writeFileSync(
    join(rootDir, "src", "agentWallet", "commandRunner.ts"),
    "resolveTrustedAgentWalletEntryPoint trustedGlobalAgentWalletPackageRoots @metamask/agent-wallet REVIEWED_AGENT_WALLET_CLI_VERSION isAbsolute(configuredPath)\n",
    "utf8",
  );
  mkdirSync(join(rootDir, "src", "policy"), { recursive: true });
  writeFileSync(join(rootDir, "src", "policy", "policyBuilder.ts"), "export function buildPolicy() { return {}; }\n", "utf8");
  mkdirSync(join(rootDir, "src", "cli"), { recursive: true });
  writeFileSync(join(rootDir, "src", "cli", "doctor.ts"), "export function liveExecuteReadinessCheck() { return {}; }\n", "utf8");
  writeFileSync(join(rootDir, "src", "cli", "liveReadonlyMatrix.ts"), "export function readOnlySweepMode() { return {}; }\n", "utf8");
  writeFileSync(join(rootDir, "src", "cli", "liveExecuteMatrix.ts"), baseLiveExecuteMatrixSource(), "utf8");
  mkdirSync(join(rootDir, "src", "output"), { recursive: true });
  writeFileSync(join(rootDir, "src", "output", "executionPresenter.ts"), baseExecutionPresenterSource(), "utf8");
  mkdirSync(join(rootDir, "src", "server"), { recursive: true });
  writeFileSync(join(rootDir, "src", "server", "httpServer.ts"), baseHttpServerSource(), "utf8");
  writeFileSync(join(rootDir, "src", "server", "webAssets.ts"), baseWebAssetsSource(), "utf8");
  writeFileSync(join(rootDir, "src", "server", "apiContract.ts"), baseApiContractSource(), "utf8");
  mkdirSync(join(rootDir, "src", "skills"), { recursive: true });
  writeFileSync(join(rootDir, "src", "skills", "skillRuntimeCli.ts"), baseSkillRuntimeCliSource(), "utf8");
  writeFileSync(join(rootDir, "src", "skills", "sweepDustSkill.ts"), baseSweepDustSkillSource(), "utf8");
  for (const [path, content] of Object.entries(options.sourceFiles ?? {})) {
    mkdirSync(dirname(join(rootDir, path)), { recursive: true });
    writeFileSync(join(rootDir, path), content, "utf8");
  }
  mkdirSync(join(rootDir, "tests"), { recursive: true });
  if (!options.sourceFiles?.["tests/planner.test.ts"]) {
    writeFileSync(
      join(rootDir, "tests", "planner.test.ts"),
      [
        "it('keeps all-supported per-chain-native groups local to each source chain', () => {});",
        "it('binds all-supported single-destination groups to explicit destination %i', () => {});",
        "it('rejects single-destination planning without an explicit destination chain', () => {});",
        "",
      ].join("\n"),
      "utf8",
    );
  }
  if (!options.sourceFiles?.["tests/sweepPipeline.test.ts"]) {
    writeFileSync(
      join(rootDir, "tests", "sweepPipeline.test.ts"),
      [
        "it('builds single-destination Preview for every supported destination without hidden defaults', () => {});",
        "it('quotes per-chain-native routes to the source-chain native token without bridge steps', () => {});",
        "",
      ].join("\n"),
      "utf8",
    );
  }
  mkdirSync(join(rootDir, "dist", "src"), { recursive: true });
  writeFileSync(join(rootDir, "dist", "src", "server.js"), "export {};\n", "utf8");

  mkdirSync(join(rootDir, "scripts"));
  writeFileSync(join(rootDir, "scripts", "setup-portable.mjs"), "export {};\n", "utf8");
  writeFileSync(join(rootDir, "scripts", "setup-windows.ps1"), "Write-Host setup\n", "utf8");
  writeFileSync(join(rootDir, "scripts", "verify-portable-release.mjs"), "export {};\n", "utf8");
  writeFileSync(join(rootDir, "scripts", "safe-preview-summary.mjs"), baseSafePreviewSummarySource(), "utf8");
  writeFileSync(
    join(rootDir, "scripts", "safe-mm-quote-field-probe.mjs"),
    options.quoteProbeSource ?? baseSafeMmQuoteFieldProbeSource(),
    "utf8",
  );
  mkdirSync(join(rootDir, "config"));
  writeFileSync(join(rootDir, "config", "token-registry.json"), options.tokenRegistry ?? "[]\n", "utf8");
  writeFileSync(join(rootDir, "config", "token-registry.json.sig.json"), "{}\n", "utf8");
  writeFileSync(join(rootDir, "config", "token-registry-public.pem"), "PUBLIC KEY\n", "utf8");

  mkdirSync(join(rootDir, "skills", "sweep-dust", "references"), { recursive: true });
  mkdirSync(join(rootDir, "skills", "sweep-dust", "workflows"), { recursive: true });
  mkdirSync(join(rootDir, "skills", "sweep-dust", "config"), { recursive: true });
  mkdirSync(join(rootDir, "skills", "sweep-dust", "runtime"), { recursive: true });
  mkdirSync(join(rootDir, "skills", "sweep-dust", "scripts"), { recursive: true });
  writeFileSync(join(rootDir, "skills", "sweep-dust", "SKILL.md"), "# Sweep Dust Skill\n", "utf8");
  writeFileSync(
    join(rootDir, "skills", "sweep-dust", "permissions.json"),
    `${JSON.stringify(validSkillPermissions(), null, 2)}\n`,
    "utf8",
  );
  writeFileSync(join(rootDir, "skills", "sweep-dust", "scripts", "sweep-dust.mjs"), "export {};\n", "utf8");
  writeFileSync(join(rootDir, "skills", "sweep-dust", "config", "token-registry.json"), "[]\n", "utf8");
  writeFileSync(join(rootDir, "skills", "sweep-dust", "config", "token-registry.json.sig.json"), "{}\n", "utf8");
  writeFileSync(
    join(rootDir, "skills", "sweep-dust", "config", "token-registry-public.pem"),
    "PUBLIC KEY\n",
    "utf8",
  );
  writeFileSync(
    join(rootDir, "skills", "sweep-dust", "runtime", "runtime-manifest.json"),
    "{}\n",
    "utf8",
  );
  writeFileSync(
    join(rootDir, "skills", "sweep-dust", "runtime", "sweep-dust-runtime.mjs"),
    "export {};\n",
    "utf8",
  );
  writeFileSync(join(rootDir, "skills", "sweep-dust", "references", "contract.md"), "# Contract\n", "utf8");
  writeFileSync(join(rootDir, "skills", "sweep-dust", "references", "safety.md"), "# Safety\n", "utf8");
  writeFileSync(join(rootDir, "skills", "sweep-dust", "workflows", "sweep.md"), "# Workflow\n", "utf8");

  mkdirSync(join(rootDir, "docs"));
  writeFileSync(join(rootDir, "docs", "security-threat-model.md"), "# Threat model\n", "utf8");
  writeFileSync(
    join(rootDir, "docs", "security-review-checklist.md"),
    options.securityChecklist ?? baseSecurityChecklist(),
    "utf8",
  );
  writeFileSync(
    join(rootDir, "docs", "security-review-report.md"),
    options.securityReviewReport ?? baseSecurityReviewReport(),
    "utf8",
  );
  writeFileSync(join(rootDir, "docs", "demo-consensys.md"), "# Demo\n", "utf8");
  if (options.demoScript !== null) {
    writeFileSync(
      join(rootDir, "docs", "demo-script.md"),
      options.demoScript ?? baseDemoScript(),
      "utf8",
    );
  }
  writeFileSync(
    join(rootDir, "docs", "controlled-canary-checklist.md"),
    [
      "# Controlled canary checklist",
      "Do not run real swaps from CI, release checks, or unattended Codex work.",
      "- `per-chain-native`: execute one tightly bounded operation that leaves dust in\n  the source chain native token.",
      "- `single-destination`: execute one tightly bounded operation into an explicit\n  destination chain and native token.",
      "Per-chain-native canary must record terminal success plus post-execution\n  read-only verification on the source chain.",
      "Single-destination canary must record terminal success plus post-execution\n  read-only verification of the expected destination effect.",
      "Changing token or native-asset selection invalidates the previous Preview and consent; run a fresh Preview and collect fresh exact consent before any later execute attempt.",
      "run this check only after terminal success; `awaiting_mfa`, `approved`, `pending`, or `broadcasted` is not enough evidence for replay safety;",
      "Public canary reports must not expose wallet addresses, quote IDs, polling IDs, transaction hashes, token addresses, calldata, raw diagnostics, `.env` values, preview hashes, token registry hashes, or internal Preview/session tokens.",
      "Canary evidence records must use this bounded public template instead of raw\nCLI output:",
      "- fresh Preview binding verified boolean;\n- active Agent Wallet binding verified boolean;\n- token registry binding verified boolean;\n- operation-count cap verified boolean;",
      "The ordinary user must not type or see wallet addresses, `.env` values, `previewHash`, `tokenRegistryHash`, quote handles, token addresses, calldata, raw diagnostics, or internal Preview/session tokens.",
      "Read-only Preview and summary-only evidence never count as execute consent or terminal canary success; real-swap readiness still requires fresh exact consent, MFA completion when required, terminal Agent Wallet success, and post-execution read-only verification.",
      "`transaction_hash_observed` and `user_operation_hash_observed` are not\n  terminal canary success by themselves; they still require terminal Agent\n  Wallet success plus post-execution read-only verification;",
      "Owner signing and MFA must be completed only by the user/operator in MetaMask; unattended Codex work must skip canaries that require wallet approval.",
      "",
    ].join("\n"),
    "utf8",
  );
  if (options.externalSecurityReview !== null) {
    writeFileSync(
      join(rootDir, "docs", "external-security-review.md"),
      options.externalSecurityReview ?? baseExternalSecurityReview(),
      "utf8",
    );
  }
  writeFileSync(
    join(rootDir, "docs", "windows-install-runbook.md"),
    options.windowsRunbook ??
      "# Windows\nNative gas top-up bridges source-chain gas before execute.\n`chains:audit` `refresh-agent-wallet-profile` means re-authenticate or reinitialize the local Agent Wallet profile, then rerun `doctor` and `chains:audit` without printing raw Agent Wallet diagnostics.\nDo not run `release:check`, `release:bundle`, or `release:verify-bundle` in parallel with `build`, because `build` cleans and rewrites compiled output under `dist`.\n",
    "utf8",
  );
  writeFileSync(
    join(rootDir, "docs", "goal-skill-first-runtime-v3.md"),
    options.goalRuntimeV3 ??
      "# Runtime v3\nNever print session contents, quote/polling IDs, Preview hashes, registry hashes, or backend instance bindings in ordinary output.\n",
    "utf8",
  );
  writeFileSync(join(rootDir, "docs", "api-contract.md"), [
    "# API contract",
    "`executionResult` may include `finalDestinationAmountObserved: true`.",
    "Public execution summaries do not expose raw final destination amounts.",
    "",
  ].join("\n"), "utf8");
  if (options.externalProviderValidation !== null) {
  writeFileSync(
    join(rootDir, "docs", "external-provider-execution-validation.md"),
      options.externalProviderValidation ?? [
        "# External provider execution validation",
        "External provider adapters are not present in the current MVP.",
        "MetaMask exposes a native validation boundary.",
        "The local backend must never submit third-party `target`, `data`, `selector`, `spender`, `recipient`, permit, approval, or bridge calldata directly.",
        "Future design must keep preview intent binding coverage for MetaMask validation handle digest, reviewed preview intent digest, and expiry.",
        "Inherited or custom-prototype handle payloads must be rejected before route validation.",
        "",
      ].join("\n"),
      "utf8",
    );
  }
  if (options.tokenRegistryGovernance !== null) {
    writeFileSync(
      join(rootDir, "docs", "token-registry-governance.md"),
      options.tokenRegistryGovernance ?? [
        "# Token registry governance",
        "## Curation Criteria",
        "A bounded `governance` object records reviewedAt, reviewer, evidence, and rollback trigger metadata.",
        "Release curation fails if a disabled metadata-only entry is still labeled `safe`.",
        "Operators sign the exact registry bytes.",
        "Existing preview intent tokens bind the registry hash.",
        "## Rollback Criteria",
        "Rollback unsafe executable entries.",
        "## Changelog",
        "",
      ].join("\n"),
      "utf8",
    );
  }
  mkdirSync(join(rootDir, "docs", "superpowers", "specs"), { recursive: true });
  writeFileSync(
    join(rootDir, "docs", "superpowers", "specs", "2026-06-14-sweep-dust-design.md"),
    options.productSpec ?? baseProductSpec(),
    "utf8",
  );
  writeFileSync(join(rootDir, "docs", "skill-package-lifecycle.md"), "# Skill package lifecycle\n", "utf8");
  writeFileSync(
    join(rootDir, "docs", "service-fee-design.md"),
    options.serviceFeeDesign ?? baseServiceFeeDesign(),
    "utf8",
  );
  mkdirSync(join(rootDir, "docs", "decisions"), { recursive: true });
  writeFileSync(join(rootDir, "docs", "decisions", "README.md"), "# Decision index\n", "utf8");
  writeFileSync(
    join(rootDir, "docs", "decisions", "0004-service-fee-activation-boundary.md"),
    "# Service fee activation boundary\n",
    "utf8",
  );
  mkdirSync(join(rootDir, "docs", "superpowers", "plans"), { recursive: true });
  writeFileSync(
    join(rootDir, "docs", "superpowers", "plans", "2026-06-14-sweep-dust-agent-wallet-mvp.md"),
    options.productPlan ?? baseProductPlan(),
    "utf8",
  );
  return rootDir;
}

function validSkillPermissions(): Record<string, unknown> {
  return {
    publicOutputProhibitions: [
      "wallet-address",
      "token-address",
      "quote-id",
      "polling-id",
      "transaction-hash",
      "calldata",
      "raw-provider-diagnostics",
      "credentials",
      "env-value",
      "preview-hash",
      "token-registry-hash",
      "preview-session-token",
      "quote-handle",
    ],
  };
}

function baseReadme(): string {
  return [
    "# Sweep Dust Agent Wallet MVP",
    "The current product flow uses one existing encrypted BYOK wallet and is not a replacement wallet.",
    "The user reviews one immutable batch Preview. Binding drift requires a fresh Preview.",
    "The current build stops at quote review and standalone Skill is guard-mode-consent-bound.",
    "It models one batch approval as a bounded local Preview. A future executable release requires a fresh Preview, exact review, and fresh bounded consent.",
    "The Agent Wallet CLI owns encrypted mnemonic storage.",
    "The reviewed dependency is MetaMask Agent Wallet CLI `8.0.0`.",
    "Existing-wallet operations use `SWEEP_DUST_BYOK_MM_HOME`, which must remain distinct from `MM_HOME`.",
    "Ordinary users never enter a wallet address, mnemonic, or password.",
    "Until independently verified execution authority exists, repository HTTP swap submission remains blocked before spawn.",
    "Ordinary users do not type wallet addresses, `.env` values, `previewHash`, `tokenRegistryHash`, quote handles, token addresses, calldata, raw diagnostics, or internal Preview/session tokens; the Skill or UI transport retains and submits those bindings internally.",
    "Relay/Jumper/Bungee can be enabled for quote-only comparison, but real execution still uses MetaMask Agent Wallet quotes only.",
    "",
  ].join("\n");
}

function baseSecurityReviewReport(): string {
  return [
    "# Security Review Report",
    "The standalone Skill is guard-mode-consent-bound and this report is not a production-readiness certification.",
    "The reviewed MetaMask Agent Wallet dependency is CLI `8.0.0`.",
    "Existing-wallet BYOK operations use `SWEEP_DUST_BYOK_MM_HOME`, which must remain distinct from `MM_HOME`.",
    "A complete plan may set `quotePlanReady`; `executionAuthorityVerified` and `submissionReady` remain false.",
    "Submission paths stop before process spawn while authority is unverified.",
    "Future execution requires a fresh exact review and bounded consent.",
    "Agent Wallet child environments exclude application and provider secrets.",
    "",
  ].join("\n");
}

function baseDemoScript(): string {
  return [
    "# Demo Script",
    "## Demo Goal",
    "Show a quote-only review flow.",
    "The reviewed contract is MetaMask Agent Wallet CLI `8.0.0`.",
    "The BYOK profile uses `SWEEP_DUST_BYOK_MM_HOME`, distinct from `MM_HOME`.",
    "`quotePlanReady` can become true while `executionAuthorityVerified` and `submissionReady` remain false.",
    "A future executable build requires independently verified authority, a fresh quote, exact review, and fresh bounded consent.",
    "Expected public output has no wallet address, token address, quote identifier, transaction identifier, calldata, raw provider output, mnemonic, password, or `.env` value.",
    "## Demo Flow",
    "End the demo at review.",
    "## Screenshot Checklist",
    "No wallet or token addresses, quote or polling identifiers, private keys, mnemonics, passwords, API tokens, calldata, or `.env` values are visible.",
    "## What To Ask MetaMask",
    "Provide a typed Agent Wallet / Extension SDK with independently verifiable execution authority.",
    "Provide opaque execute-by-reviewed-quote handles.",
    "",
  ].join("\n");
}

function baseExternalSecurityReview(): string {
  return [
    "# External Security Review",
    "The standalone Skill is guard-mode-consent-bound and uses MetaMask Agent Wallet CLI `8.0.0`.",
    "Execution authority is unverified on the HTTP path, so that boundary is zero-spawn.",
    "`SWEEP_DUST_BYOK_MM_HOME` and `MM_HOME` require profile isolation; review active account binding.",
    "`quotePlanReady` is distinct from `executionAuthorityVerified` and `submissionReady`; this is not production readiness.",
    "Read-only and live-readonly evidence uses redaction that omits raw CLI output, raw provider output, and raw diagnostics.",
    "Live-readonly evidence depends on external services and cannot prove terminal swap behavior.",
    "## Evidence Map",
    "Review CLI version and pre-spawn revalidation, Preview/consent binding, expiry, drift, replay protection, and package truthfulness.",
    "## Review Questions",
    "## Current Red Lines",
    "## Current Residual Risks",
    "",
  ].join("\n");
}

function baseApiContractSource(): string {
  return [
    "export const apiContract = {",
    "  schemas: {",
    "    publicSweepExecutionResult: {",
    "      properties: {",
    "        finalDestinationAmountObserved: { type: \"boolean\" },",
    "      },",
    "    },",
    "    sweepPreviewSkip: {",
    "      required: [\"chainId\", \"token\", \"symbol\", \"code\", \"diagnosticCode\", \"reason\"],",
    "      properties: {",
    "        diagnosticCode: {",
    "          enum: [",
    "            \"risk_not_executable\",",
    "            \"no_quote_insufficient_native_gas\",",
    "            \"no_quote_unavailable\",",
    "            \"not_profitable\",",
    "            \"policy_scope\",",
    "            \"policy_fee_cap\",",
    "            \"policy_native_reserve_protected\",",
    "            \"policy_native_gas_top_up\",",
    "            \"policy_native_gas_top_up_scope\",",
    "            \"policy_native_gas_top_up_quote_unavailable\",",
    "            \"policy_native_gas_top_up_funding_reserve\",",
    "            \"policy_native_gas_top_up_sweep_cap\",",
    "            \"policy_native_gas_top_up_fee_cap\",",
    "            \"policy_native_gas_top_up_route_quality\",",
    "            \"policy_sweep_cap\",",
    "            \"policy_route_quality\",",
    "            \"policy_other\",",
    "            \"execution\",",
    "            \"unsupported_destination_native\",",
    "            \"unsupported\",",
    "          ],",
    "        },",
    "      },",
    "    },",
    "    metamaskExtensionDustSweepIntent: {",
    "      required: [\"action\", \"skippedDiagnosticCodes\", \"mustRequireFreshApprovalWhen\"],",
    "      properties: {",
    "        skippedDiagnosticCodes: { items: { enum: [",
    "          \"risk_not_executable\",",
    "          \"no_quote_insufficient_native_gas\",",
    "          \"no_quote_unavailable\",",
    "          \"not_profitable\",",
    "          \"policy_scope\",",
    "          \"policy_fee_cap\",",
    "          \"policy_native_reserve_protected\",",
    "          \"policy_native_gas_top_up\",",
    "          \"policy_native_gas_top_up_scope\",",
    "          \"policy_native_gas_top_up_quote_unavailable\",",
    "          \"policy_native_gas_top_up_funding_reserve\",",
    "          \"policy_native_gas_top_up_sweep_cap\",",
    "          \"policy_native_gas_top_up_fee_cap\",",
    "          \"policy_native_gas_top_up_route_quality\",",
    "          \"policy_sweep_cap\",",
    "          \"policy_route_quality\",",
    "          \"policy_other\",",
    "          \"execution\",",
    "          \"unsupported_destination_native\",",
    "          \"unsupported\",",
    "        ] } },",
    "        mustRequireFreshApprovalWhen: { items: { enum: [\"skipped-diagnostic-code-changed\", \"preview-hash-changed\"] } },",
    "      },",
    "    },",
    "  },",
    "};",
    "",
  ].join("\n");
}

function baseExecutionPresenterSource(): string {
  return [
    "export interface PublicSweepExecutionResult {",
    "  finalDestinationAmountObserved?: boolean;",
    "}",
    "export function publicSweepExecutionResult(result) {",
    "  return result.finalDestinationAmountRaw === undefined ? {} : { finalDestinationAmountObserved: true };",
    "}",
    "",
  ].join("\n");
}

function baseWebAssetsSource(): string {
  return [
    "function renderPreview(preview) {",
    "  const skippedRows = preview.skipped.map((item) => blockedReasonLabel(item.diagnosticCode));",
    "  return skippedRows.join(\"\");",
    "}",
    "function skippedAssetStatusLabel(item) {",
    "  return \"unavailable\";",
    "}",
    "",
  ].join("\n");
}

function baseSafePreviewSummarySource(): string {
  return [
    "function buildSafeSummary(parsed) {",
    "  return {",
    "    ok: true,",
    "    expectedResultPresent: typeof parsed.summary?.expectedResult === \"string\",",
    "    estimatedFeeTotalUsd: safeDecimalString(parsed.summary?.fees?.estimatedTotalUsd),",
    "    maxFeePerOperationUsd: safeDecimalString(parsed.summary?.fees?.maxAllowedPerOperationUsd),",
    "    sweepDustServiceFeeUsd: safeDecimalString(parsed.summary?.fees?.sweepDustServiceFeeUsd),",
    "    blockedDiagnosticDetails: safeBlockedDiagnosticDetails(parsed.summary?.blockedDiagnosticDetails),",
    "    blockedReasonGroups: safeBlockedReasonGroups(parsed.summary?.blockedReasonGroups),",
    "  };",
    "}",
    "",
    "function safeDecimalString(value) { return typeof value === \"string\" ? value : undefined; }",
    "function safeBlockedDiagnosticDetails(value) { return value ? {} : null; }",
    "function safeBlockedReasonGroups(value) { return value ? {} : null; }",
    "",
  ].join("\n");
}

function baseSafeMmQuoteFieldProbeSource(): string {
  return [
    "const argv = [];",
    "if (argv.length !== 6) throw new Error('invalid');",
    "function assertSupportedProbeChains(input) { return input; }",
    "const input = {};",
    "assertSupportedProbeChains(input, []);",
    "class AgentWalletAdapter {}",
    "new AgentWalletAdapter();",
    "new AbortController();",
    "console.log(JSON.stringify({ ok: false, execute: false, rawExposed: false }));",
    "async function runProbe() { return 0; }",
    "process.exitCode = await runProbe();",
    "",
  ].join("\n");
}

function baseSkillRuntimeCliSource(): string {
  return [
    "const previewValueArguments = new Set([",
    "  \"--sweep-mode\",",
    "  \"--source-chains\",",
    "  \"--destination-chain\",",
    "  \"--max-fees-usd\",",
    "]);",
    "export function runSkillRuntimePreflight() {",
    "  return { checks: { agentWallet: { capabilitySummary: { sequentialFallback: true, experimentalExecutionDisabled: true, experimentalCapabilitiesAdvertised: false } } } };",
    "}",
    "export async function runSkillRuntimeExecute() {",
    "  const executionLease = acquireSweepJobExecutionLease({ jobStore, sweepId });",
    "  let stopLeaseHeartbeat = () => undefined;",
    "  try {",
    "    stopLeaseHeartbeat = executionLease.startHeartbeat();",
    "    return runPipeline({",
    "      agentWallet: executionLease.bindAgentWallet(agentWallet),",
    "      statusStore: executionLease.bindStatusStore(statusStore),",
    "      jobStore: executionLease.jobStore,",
    "    });",
    "  } finally {",
    "    stopLeaseHeartbeat();",
    "    executionLease.release();",
    "  }",
    "}",
    "",
  ].join("\n");
}

function baseHttpServerSource(): string {
  return [
    "function applyPreviewTokenSelection(parsed, context) {",
    "  const selection = runtimeState(context).previewTokenSelections.resolveWithMetadata({});",
    "  if (selection.invalidatesRetainedPreviewKey) {",
    "    runtimeState(context).retainedPreviews.delete(selection.invalidatesRetainedPreviewKey);",
    "  }",
    "  parsed.settings = { ...parsed.settings, includeTokens: selection.filters };",
    "}",
    "",
    "function createPreviewTokenSelection(parsed, result, context, previewIntent, clientPreviewIntentToken = previewIntent.token) {",
    "  return runtimeState(context).previewTokenSelections.create({",
    "    invalidatesRetainedPreviewKey: previewIntentTokenHash(clientPreviewIntentToken),",
    "  });",
    "}",
    "",
    "function cloneSweepPipelineSettings() { return {}; }",
    "export async function handleHttpRequest(context) {",
    "  if (context.path === \"/sweeps/execute\") {",
    "    let executionLease;",
    "    let stopLeaseHeartbeat = () => undefined;",
    "    try {",
    "      executionLease = acquireSweepJobExecutionLease({ jobStore, sweepId });",
    "      stopLeaseHeartbeat = executionLease.startHeartbeat();",
    "      jobStore = executionLease.jobStore;",
    "      return runHttpSweep(parsed, context, jobStore, executionLease);",
    "    } finally {",
    "      stopLeaseHeartbeat();",
    "      executionLease?.release();",
    "    }",
    "  }",
    "}",
    "async function runHttpSweep(parsed, context, jobStore, executionLease) {",
    "  if (parsed.mode === \"execute\" && !executionLease) {",
    "    throw new Error(\"execution_lease_unsupported\");",
    "  }",
    "  const pipelineAgentWallet = executionLease.bindAgentWallet(agentWallet);",
    "  const pipelineStatusStore = executionLease.bindStatusStore(statusStore);",
    "  return runSweepPipeline({ agentWallet: pipelineAgentWallet, statusStore: pipelineStatusStore, jobStore });",
    "}",
    "",
  ].join("\n");
}

function baseSweepDustSkillSource(): string {
  return [
    "export function buildSkillSweepDustPreviewResult() {",
    "  return {",
    "    summary: { maxSlippagePercent: \"10\" },",
    "    consent: { maxSlippagePercent: \"10\" },",
    "  };",
    "}",
    "export function skillSweepDustDescriptor() { return {}; }",
    "",
  ].join("\n");
}

function baseProductSpec(): string {
  return [
    "# Sweep Dust Product Design",
    "## Strategic Direction: MetaMask-Native Dust Sweep Intent",
    "The target is a MetaMask-native Dust Sweep Intent.",
    "- A MetaMask Extension UX entry point: `Sweep dust`.",
    "- One bounded approval rather than per-transaction prompts.",
    "- MetaMask Agent Wallet is the executable provider.",
    "- External provider adapters are removed from the current MVP.",
    "",
  ].join("\n");
}

function baseProductPlan(): string {
  return [
    "# Sweep Dust Agent Wallet MVP Implementation Plan",
    "**Strategic product goal:** Shape the MVP as a reference implementation for a MetaMask-native Dust Sweep Intent.",
    "The durable product surface is a MetaMask Extension `Sweep dust` flow with one bounded approval and execution inside the MetaMask Agent Wallet boundary.",
    "External provider adapters are removed from the current MVP.",
    "",
  ].join("\n");
}

function baseServiceFeeDesign(): string {
  return [
    "# Service fee design",
    "Failed, cancelled, blocked, MFA-pending, and uncertain states collect zero fee.",
    "For partial execution, charge only successful operations and reconcile each operation once.",
    "Show Sweep Dust fee, MetaMask/provider fee, gas and bridge fees, total cost, and net received before consent.",
    "",
  ].join("\n");
}

function baseLiveExecuteMatrixSource(): string {
  return [
    "export async function runSingle() {",
    "  await executeReservedLivePlan({ route: \"single\" });",
    "  return {",
    "    summary: {",
    "      mode: \"execute\",",
    "      execute: true,",
    "      previewBindingVerified: true,",
    "      tokenRegistryBindingVerified: true,",
    "    },",
    "  };",
    "}",
    "export async function runSequential() {",
    "  await executeReservedLivePlan({ route: \"sequential\" });",
    "  return {",
    "    summary: {",
    "      mode: \"execute\",",
    "      execute: true,",
    "      previewBindingVerified: true,",
    "      previewBindingChainCount: previewHashesByChain.size,",
    "      tokenRegistryBindingVerified: true,",
    "    },",
    "  };",
    "}",
    "async function executeReservedLivePlan() {",
    "  const lease = acquireSweepJobExecutionLease({ jobStore, sweepId });",
    "  let stopHeartbeat = () => undefined;",
    "  try {",
    "    stopHeartbeat = lease.startHeartbeat();",
    "    const jobStore = lease.jobStore;",
    "    lease.bindAgentWallet(agentWallet);",
    "    lease.bindStatusStore(statusStore);",
    "    return jobStore;",
    "  } finally {",
    "    stopHeartbeat();",
    "    lease.release();",
    "  }",
    "}",
    "",
  ].join("\n");
}

function baseLiveExecuteMatrixEntrypointSource(): string {
  return [
    "export function formatLiveExecutePreflightSummaryOnlyReport(report) {",
    "  return {",
    "    route: { sourceChainCount: report.route.sourceChainIds.length },",
    "    capCount: Object.keys(report.caps).length,",
    "    bindingChecks: {",
    "      previewHashPresent: typeof report.hashes?.previewHash === \"string\",",
    "      tokenRegistryHashPresent: typeof report.hashes?.tokenRegistryHash === \"string\",",
    "    },",
    "    live: { blockerCount: 0, warningCount: 0 },",
    "  };",
    "}",
    "",
    "function safePreflightExecutionSettings() { return {}; }",
    "",
  ].join("\n");
}

function baseLiveReadonlyMatrixEntrypointSource(): string {
  return [
    "export function run(event) {",
    "  process.stderr.write(`${JSON.stringify(formatLiveReadonlyProgressJsonlEvent(event))}\\n`);",
    "}",
    "export function formatLiveReadonlyProgressJsonlEvent(event) {",
    "  const source = event;",
    "  const compact = { type: \"live_readonly_progress\" };",
    "  const fields = [",
    "    \"phase\",",
    "    \"completedChainCount\",",
    "    \"totalChainCount\",",
    "  ];",
    "  for (const field of fields) {",
    "    const value = source[field];",
    "    if (field === \"phase\") {",
    "      const phase = safeCompactLabel(value);",
    "      if (phase) { compact.phase = phase; }",
    "      continue;",
    "    }",
    "    const numeric = numericSummaryField(value);",
    "    if (numeric !== undefined) { compact[field] = numeric; }",
    "  }",
    "  return compact;",
    "}",
    "",
    "export function formatLiveReadonlyMatrixSummaryOnlyReport(report) { return report; }",
    "function safeCompactLabel(value) { return value; }",
    "function numericSummaryField(value) { return value; }",
    "",
  ].join("\n");
}

function baseAgentWalletAdapterSource(): string {
  return [
    "export class AgentWalletAdapter {",
    "  async probeControlledExecutionCapability() {",
    "    const quoteHelp = { stdout: '--strategy --all-quotes --smart --gasless --batch' };",
    "    const smarterSwapRouting = hasCommandCapability(quoteHelp.stdout, 'swap quote', '--smart', ['--smart', '--toon']) || hasCommandCapability(quoteHelp.stdout, 'swap quote', '--smarter', ['--smarter', '--toon']);",
    "    const gaslessSwap = hasCommandCapability(quoteHelp.stdout, 'swap quote', '--gasless', ['--gasless', '--toon']);",
    "    const atomicMultiTokenBatch = hasCommandCapability(quoteHelp.stdout, 'swap quote', '--batch', ['--batch', '--toon']);",
    "    return { smarterSwapRouting, gaslessSwap, atomicMultiTokenBatch };",
    "  }",
    "  async quoteSwap(input) {",
    "    const args = ['swap', 'quote'];",
    "    args.push('--all-quotes', '--json');",
    "    return this.runMmReadOnly(args);",
    "  }",
    "}",
    "function hasCommandCapability() { return true; }",
    "",
  ].join("\n");
}

function baseSecurityChecklist(): string {
  return `## Current Red Lines
- Do not execute real swaps in automated tests.
- Do not treat read-only Preview or \`--summary-only\` evidence as execute consent or terminal canary success.
- Do not run \`e2e:live-execute\` unless the current shell explicitly sets every required \`SWEEP_DUST_LIVE_EXECUTE_*\` guard, including the expected wallet, reviewed Preview and registry hashes, consent, route, and bounded caps.
- Controlled live execute matrix checks storage-hardening blockers directly before reading the Agent Wallet address, quoting, or executing; it does not rely only on doctor, CLI preflight, or HTTP preflight.
- Controlled live execute fails closed before quoting or executing when the active Agent Wallet address is unavailable or does not exactly match \`SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET\`.
- Every Agent Wallet quote submission re-reads the active wallet address; an unavailable or changed address stops that and all remaining submissions before \`executeQuote\`.
- Native-paid Agent Wallet 8.0.0 quotes require a conservative \`networkFee.usd\` estimate derived from current source-chain native balance valuation before becoming executable; missing price evidence blocks the route, Preview includes that estimate in \`estimatedFeesUsd\`, and execute recomputes it against the reviewed per-operation fee cap before every submission.
- Gas-included Agent Wallet 8.0.0 source-token service and relay fees bind raw amounts and opaque asset identities into Preview; execute reprices them from the fresh raw balance and current USD valuation with upward rounding, and identity, price, or per-operation fee-cap drift makes zero \`executeQuote\` calls.
- Ordinary CLI, HTTP, and UI flows default to profitability-first (\`allowUneconomicSwaps=false\`) so strictly positive net USD is required while quote, positive gross output, risk, slippage, per-operation fee cap, native reserve/outflow, route, and fresh-balance guards still pass. Explicit \`allowUneconomicSwaps=true\` opts into zero-net cleanup admission, and either value is Preview/consent/execute bound.
- \`doctor\` CLI and the authenticated local HTTP endpoint run the same bounded version, auth-status, init-status, and active-EVM-wallet probes; failures expose only bounded categories and recovery actions, never raw CLI output or wallet addresses.
- Do not add external execution until a separate reviewed security design and MetaMask-native binding boundary exist.
- Do not treat Agent Wallet CLI text parsing as a permanent production contract.
- Do not expose the local HTTP API beyond localhost.
- Do not skip Preview and preflight before a real job.
- Do not add tokens to the registry without a curation process and a signed registry update.
- Do not add executable tokens without updating \`docs/token-registry-governance.md\` changelog and rollback criteria.
- \`chains:audit\` verifies the configured production mainnet supported-chain ids are present in \`mm chains list --toon\` EIP-155 output, reports reviewed non-MVP Agent Wallet chains as \`diagnosticOnlyAgentWalletChainIds\`, and fails on unknown extra EIP-155 ids via \`unclassifiedAgentWalletChainIds\`.
- \`chains:audit\` separates Agent Wallet ERC-20 discovery from native-balance discovery: Avalanche and Celo remain Agent Wallet ERC-20 discovery chains, while their native balances are reported under RPC native fallback chain ids \`[43114, 42220]\`.
- \`chains:audit\` Agent Wallet discovery failures return \`nextAction: refresh-agent-wallet-profile\` with bounded command args and exit code only, without raw stdout, stderr, wallet diagnostics, addresses, quote ids, polling ids, or secrets.
- The supported-chain catalog security gate requires unique chain ids, unique normalized aliases, explicit execution-safe status, explicit Agent Wallet balance-discovery coverage metadata, and complete RPC/native token metadata before release.
- Product ERC-20 inventory is supplied by MetaMask Agent Wallet. \`SWEEP_DUST_ERC20_DISCOVERY_URL\` is not wired into product inventory and cannot enumerate or add assets; bounded RPC fallbacks resolve only metadata/raw balance for already discovered identities.
- Agent Wallet parse-shape diagnostics collapse execution-shaped field names such as quote IDs, polling IDs, token addresses, calldata, provider requests, transaction requests, transaction hashes, spenders, recipients, and user-operation payloads into a bounded \`unsafe-payload-key\` bucket before public diagnostics or aggregate blocker details can include them.
- Live-readonly and Skill Advanced/operator parse-shape summaries also sanitize compound \`object.keys.*\` buckets segment by segment, so mixed safe and execution-shaped field labels cannot expose quote IDs or calldata-shaped names.
- Live-readonly \`--summary-only\` output is a user-facing aggregate Preview only: it omits internal/public Preview session tokens, preview hashes, registry hashes, quote IDs, token addresses, calldata, raw diagnostics, wallet diagnostics, and raw route rows even when the full read-only report contains them.
- Doctor and public setup guidance treat remote portfolio discovery as unsupported and never require, validate for product use, or print \`SWEEP_DUST_ERC20_DISCOVERY_URL\`.
- Executable MetaMask Agent Wallet quotes must match the requested source/destination chain, source/destination symbol, and human amount before quote IDs can enter an executable plan.
- Native route executable quotes must match both the reviewed human amount and its 18-decimal raw amount before executeQuote is called.
- Reviewed preview hash binds skipped-route diagnostic codes, so a policy/no-quote/risk explanation category change requires a fresh preview approval.
- Skipped-route diagnostics prefer bounded machine \`diagnosticCode\` fields; sanitized human reason text is a legacy fallback and cannot override the machine code.
- HTTP/UI sweep settings enforce hard USD ceilings before preview, job creation, or execute: minimum dust at 100 USD, maximum dust per token at 1,000 USD, native minimum bridge and destination native target at 100 USD, and per-operation fee plus native gas reserve at 25 USD. New ordinary clients do not send or display an aggregate total cap.
- Destination symbols must match the selected destination chain native token before preview, job creation, or execute; supported native symbols include ETH, POL, BNB, AVAX, and CELO.
- Preview responses bind selected dust value, maximum total outflow, per-operation fee cap, aggregate Agent Wallet route fees, disabled zero Sweep Dust service fee, slippage, native gas reserve, native minimum bridge, destination native target, and native sweep percent. The ordinary UI explicitly shows maximum total outflow and \`Sweep Dust service fee: Disabled (0 bps; 0 USD cap)\`; any fee-policy drift is labeled unsafe. When every executable 8.0.0 step has complete gas economics, the main UI separates MetaMask service fees from remaining gas/network/route/bridge fees; incomplete evidence falls back to an honest aggregate-only total. The fixed execution provider remains hidden from the ordinary flow.
- Preview policy scope renders selected source chains, destination, executable provider, and reviewed token safety summaries without raw token amounts; this scope is bound into the reviewed preview hash.
- The API contract exposes a MetaMask Extension Dust Sweep Intent schema that binds source chains, destination, dust thresholds, native gas reserve, per-operation fee cap, slippage cap, policy scope, Guard Mode policy, preview intent, skipped diagnostic codes, fresh-approval triggers, and the MetaMask Agent Wallet execution boundary.
- Native MetaMask quote handles must echo reviewed route, slippage, expected raw output, minimum raw output, and fee USD fields, and native execute calls require reviewed preview, registry, policy expiry, chain scope, native gas reserve, cap, and slippage metadata before the host receives a quote handle for execution.
- Machine-readable \`hostExecutionProhibitions\` in the Extension intent contract forbids raw calldata, raw transaction requests, provider requests, signing methods, approval payloads, third-party router payloads, quote IDs as preview data, secret material, raw provider diagnostics, and execution-provider fallback from crossing into the local app boundary.
- Preview UI explains skipped-route reasons, bounded machine-readable skipped diagnostic codes, native gas top-up purpose, and when policy or route changes require a fresh approval.
- Machine-readable \`/contract\` schema requires bounded \`preview.skipped[].diagnosticCode\` enum values for MetaMask Extension/native UI handoff.
- Token safety feed simulation verdicts can downgrade curated tokens for malicious-transfer, approval-expanding, honeypot, fee-on-transfer, blacklist, privileged-owner, paused, frozen, proxy-upgrade-risk, rebasing balance behavior, mutable token supply, owner-mint, mutable fee/trading controls, tax, and sellability behavior before quote creation.
- Token simulation trace feeds accept only bounded transfer/approval/sell/state result fields, including drain-on-transfer, transfer/approval/sell native-balance drain, transfer-triggered external calls, unexpected external call targets, transfer/sell supply mutation, unexpected recipient/spender, unchanged transfer recipient balance, transfer sender/recipient blacklisting, approval/sell blacklist side effects, transfer/sell max-amount limits, sender/recipient loss bps, approval-triggered external calls, approval balance mutation, allowance mismatch, nonzero allowance reset requirements, permit-only approval requirements, unlimited approval, non-revocable approval, buy-succeeds-sell-fails honeypot, no sell output, unchanged sell output balance, unexpected sell output token, unexpected sell output recipient, sell input drain beyond requested amount, whitelist-only sell, blocked DEX router/pair/aggregator route, unavailable sell liquidity, sell shortfall/tax, blacklist, paused/frozen, trading-disabled, transfer-restricted, sanctions-risk, rebasing balance behavior, mutable token supply, mutable fee controls, mutable trading rules, proxy, hidden owner, owner-mint, and privileged owner signals; reject calldata/provider payload fields; and convert simulator evidence into non-executable risk downgrades before quote creation.
- Unsafe simulation verdicts take precedence over contradictory safe feed labels and cannot be overridden into executable routes.
- Safety feed and simulation feed explicit reason text rejects credential-shaped or execution-id-shaped diagnostics before those reasons can reach preview, audit, or UI surfaces.
- Optional local token safety evidence and the pinned official GoPlus endpoint can downgrade curated-safe tokens to non-executable risk levels; arbitrary remote safety-feed URLs are rejected by native production transport and cannot become trust roots.
- Optional GoPlus token security checks hard-block honeypot/cannot-sell, blacklist, proxy, owner-control, owner-mint, mutable fee/blacklist, tax-above-policy, paused/frozen, and sanctions signals. Benign missing/omitted coverage may remain warning-tier \`AUTO_ELIGIBLE\` but cannot bypass quote/simulation or execute gates.
- Local, built-in Honeypot.is, or HTTPS adaptive admission security evidence is used only when GoPlus omits a candidate or the GoPlus provider response is unavailable, rejects execution-shaped fields, sends only chain id and token address with explicit external lookup consent, and cannot override unsafe GoPlus, safety-feed, policy, quote, or execution guards. The built-in simulation is enabled by default once that consent exists and can be explicitly disabled by an operator.
- Adaptive admission external lookup consent can also enable token-address-only GeckoTerminal decimals lookup for ERC-20 metadata resolution; it must not send wallet addresses, balances, calldata, quote ids, polling ids, or execution payloads.
- Extra per-chain read-only ERC-20 metadata RPC fallbacks must use HTTPS URLs without credentials, query, or fragment, remain limited to read-only decimals and \`balanceOf\` calls, and disable contract-controlled CCIP Read/offchain HTTP resolution.
- \`curation:status\` is read-only and reports only local artifact presence/counts, bounded review blocked-code counts, optional signature verification state, and bounded next action without token addresses, artifact paths, raw evidence, registry contents, quote IDs, calldata, key material, wallet diagnostics, or secrets; when draft entries are blocked only by metadata verification, sellability, and liquidity evidence gaps, and provider/positive evidence is absent, the next action points to explicit-consent provider evidence collection.
- Optional live-readonly private curation artifacts are created exclusively with owner-only mode or a verified private Windows ACL; ACL failure removes the newly created file, and public output reports only write status and candidate count without token addresses, balances, raw reasons, output path, quote IDs, calldata, or wallet secrets.
- \`curation:provider-evidence --preflight\` validates draft/provider readiness without sending token addresses, fetching providers, or writing output; fetch mode requires explicit external lookup consent before sending private candidate token addresses to DexScreener, GeckoTerminal, GoPlus, or similar provider APIs, validates HTTPS provider endpoints, writes only a private local provider-evidence artifact, and prints only aggregate counts plus bounded skip-code counts.
- \`curation:positive-evidence\` normalizes local provider evidence into bounded positive evidence only when metadata matches the draft, liquidity is positive, sellability is true, tax is within policy, every required security field has explicit positive coverage, and honeypot, blacklist, pause/freeze, proxy, owner-risk, and sanctions flags are false.
- \`SWEEP_DUST_AGENT_WALLET_ADAPTER=native\` is fail-closed in the local MVP until the MetaMask host injects a typed native Agent Wallet client.
- The native MetaMask Agent Wallet adapter requires the complete typed quote-handle gateway surface before calling any host method.
- The native MetaMask Agent Wallet adapter validates the injected wallet address as an EVM address, rejects unsafe quote or polling identifiers, rejects quote handles whose source symbol, destination symbol, source chain, destination chain, human amount, slippage, expected raw output, minimum raw output, or fee USD metadata drift from the requested quote input/economics, and rejects unknown pending request statuses before they enter planning, execution, recovery, or audit paths.
- The native MetaMask Agent Wallet adapter rejects quote and pending-request handles that include own, inherited, or nested raw execution payload fields such as calldata, calls, transaction requests, user operations, authorization lists, target, spender, recipient, permit, value, or transaction hash before they enter planning, execution, recovery, or audit paths.
- The native MetaMask Agent Wallet adapter rejects unsafe or oversized read-only host text from auth status, wallet initialization status, balance scans, and swap status before it can enter preflight, scanner, UI, logs, or API responses.
- Executor completion requires a follow-up terminal-success swap status after Agent Wallet submission; \`awaiting_mfa\`, \`pending\`, \`broadcasted\`, and \`approved\` requests remain non-success states and cannot emit a completed execution result.
- Doctor storage hardening reports active atomic state encryption state, atomic backup encryption state, corrupt artifact count, SQLite WAL/SHM/rollback/master-journal/sidecar lock/index/corrupt metadata presence or counts, and legacy JSONL artifact states without returning file contents.
- Real execute preflight and HTTP/CLI execute paths require \`SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY\` so SQLite job/audit payloads are encrypted before live swaps.
- \`storage:migrate\` dry-runs by default, encrypts readable plaintext active atomic state, atomic backups, and legacy JSONL job/audit lines in place, requires \`--checkpoint-sqlite\` before requesting \`PRAGMA wal_checkpoint(TRUNCATE)\` for SQLite WAL/SHM metadata, and blocks rollback/master-journal, SQLite sidecar lock/index metadata, and corrupt SQLite artifacts for manual review without reading or deleting it.
- \`storage:migrate -- --harden-private-acl\` is dry-run by default; only the explicit \`--apply\` form restricts and re-verifies the owned dedicated storage root and exact private artifacts. It never recursively changes unrelated siblings. Failure remains bounded and state files are not deleted, moved, or rewritten by ACL recovery.
- Execute preflight and real execute block on readable plaintext active atomic state, atomic backups, or legacy JSONL artifacts, unreadable storage artifacts, persistent atomic locks, corrupt atomic artifacts, SQLite rollback/master-journal metadata, orphaned SQLite WAL/SHM metadata without the configured database file, SQLite sidecar lock/index metadata, and corrupt SQLite storage artifacts; SQLite WAL/SHM metadata beside an existing database remains diagnostic/checkpoint-only.
- Job read and diagnostics endpoints expose compact recovery state and wallet execution identifier counts/booleans instead of wallet address, route settings, registry hash, raw quote IDs, polling IDs, transaction hashes, or error arrays.
- Doctor live-execute readiness includes storage-hardening blockers as safe messages, so configured consent/caps cannot appear ready while plaintext, unreadable, lock, or corrupt storage artifacts remain.
- Retained execution plans carry the exact Preview settings hash; the machine-readable reasoning gate blocks missing, malformed, or changed settings before Agent Wallet execute.
- Retained Preview settings, bundled Skill builders, standalone Skill runtime Preview arguments, local Preview sessions, policy building, and doctor live-execute readiness reject missing or invalid \`sweepMode\` before job creation, policy construction, or Agent Wallet execution; no retained path may fall back to a hidden \`single-destination\` mode.
- Large-wallet Skill Preview keeps ordinary \`summary\` aggregate-only and caps Advanced/operator selected and blocked asset samples with omitted counts; token addresses, quote IDs, calldata, raw diagnostics, preview hashes, token registry hashes, and Preview session tokens stay out of summary, consent, and capped asset rows.
- Fresh token revalidation requires a present bigint raw balance and integer decimals in \`0..36\`; missing runtime fields cannot pass JavaScript comparisons as an implicit valid balance.
- Insufficient native gas quote failures for curated executable dust trigger a bounded native gas top-up quote and one dust quote retry before the token is skipped.
- Native gas top-up funding selection accounts for cumulative accepted top-up value plus quoted route fees before accepting a funding chain, falls back or skips instead of draining the funding chain below its native reserve, and does not collect native surplus from chains already funding gas top-ups in the same plan.
- After a native gas top-up quote completes, executor polls the target-chain native reserve before submitting the dependent dust quote, records source chain, target chain, attempt count, and delay in sanitized audit metadata, and pauses only after the bounded wait is exhausted.
- Failed jobs with \`native_gas_top_up_not_ready\` tell the operator to inspect audit, wait for target-chain native gas, rerun Preview, and start a new job instead of recovering through MFA.
- Public synchronous execute summaries may expose only whitelisted recovery guidance for \`native_gas_top_up_not_ready\` and still omit raw execution errors.
- Executor preflight rejects gas top-ups whose target is not a selected source chain, native surplus bridges whose destination is not the final policy chain, and recomputed per-operation fee cap violations before calling executeQuote.
- Execute mode requires a reviewed preview hash before scanning, quoting, creating a job, or calling Agent Wallet execution.
- Execute mode rejects a bound token registry hash that differs from the signed registry metadata before scanning, quoting, creating a job, or calling Agent Wallet execution.
- \`release:check\` fails when detached registry signature metadata does not match the current shipped registry SHA-256 and byte length, even before optional public-key verification.
- \`release:sign-bundle\` signs exact verified \`release-manifest.json\` bytes with Ed25519 into a deterministic detached artifact outside the bundle; \`release:verify-signature\` rechecks bundle integrity and rejects wrong keys, changed manifests, malformed artifacts, and in-bundle signature paths.
`;
}
