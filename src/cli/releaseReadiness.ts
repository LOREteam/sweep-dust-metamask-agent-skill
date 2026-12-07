import { createHash, createPublicKey, verify } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";

import { SUPPORTED_CHAIN_IDS } from "../config/supportedChains.js";
import { REVIEWED_AGENT_WALLET_CLI_VERSION } from "../config/agentWalletCliContract.js";
import {
  agentWalletExecutionAuthority,
  agentWalletExecutionAuthorityBlocker,
  type AgentWalletExecutionAuthority,
} from "../agentWallet/executionAuthority.js";
import {
  loadTokenRegistry,
  maxTokenRegistryBytes,
  maxTokenRegistryKeyBytes,
  tokenRegistryCurationFindings,
} from "../config/tokenRegistry.js";
import { apiContract } from "../server/apiContract.js";
import { readBoundedRegularFile, readBoundedUtf8File } from "../storage/boundedFile.js";
import { validateLiveCanaryEvidenceSet } from "./liveCanaryEvidence.js";
import { buildSecurityAuditReport } from "./securityAudit.js";
import { skillPackageSourceMatchesAllowlist } from "./skillPackage.js";

type ReleaseGateStatus = "pass" | "fail" | "requires-consent" | "requires-evidence";
const maxReleaseMetadataBytes = 4 * 1024 * 1024;

export interface ReleaseReadinessGate {
  id: string;
  status: ReleaseGateStatus;
  message: string;
}

export interface ReleaseReadinessReport {
  ok: boolean;
  gates: ReleaseReadinessGate[];
}

export interface ReleaseReadinessInput {
  packageJsonPath?: string;
  docsDir?: string;
  rootDir?: string;
  canaryEvidenceDir?: string;
  nowUnixSeconds?: number;
  requireLiveCanaryEvidence?: boolean;
}

export function buildReleaseReadinessReport(input: ReleaseReadinessInput = {}): ReleaseReadinessReport {
  const packageJsonPath = input.packageJsonPath ?? "package.json";
  const docsDir = input.docsDir ?? "docs";
  const rootDir = input.rootDir ?? dirname(packageJsonPath);
  const requireProductionExecutionEvidence = input.requireLiveCanaryEvidence ?? true;
  const scripts = readPackageScripts(packageJsonPath);
  const gates: ReleaseReadinessGate[] = [
    scriptGate(scripts, "build", "script-build"),
    scriptGate(scripts, "test", "script-test"),
    scriptGate(scripts, "setup:windows", "script-setup-windows"),
    scriptGate(scripts, "setup:portable", "script-setup-portable"),
    scriptGate(scripts, "doctor", "script-doctor"),
    scriptGate(scripts, "env:diagnose", "script-env-diagnose"),
    scriptGate(scripts, "e2e:local", "script-e2e-local"),
    scriptGate(scripts, "e2e:live-readonly", "script-e2e-live-readonly"),
    scriptGate(scripts, "e2e:live-execute", "script-e2e-live-execute"),
    scriptGate(scripts, "registry:sign", "script-registry-sign"),
    scriptGate(scripts, "registry:verify", "script-registry-verify"),
    scriptGate(scripts, "curation:status", "script-curation-status"),
    scriptGate(scripts, "curation:provider-evidence", "script-curation-provider-evidence"),
    scriptGate(scripts, "curation:positive-evidence", "script-curation-positive-evidence"),
    scriptGate(scripts, "storage:migrate", "script-storage-migrate"),
    scriptGate(scripts, "chains:audit", "script-chains-audit"),
    scriptGate(scripts, "ci:verify-portable-release", "script-ci-verify-portable-release"),
    scriptGate(scripts, "security:audit-local", "script-security-audit-local"),
    scriptGate(scripts, "release:manifest", "script-release-manifest"),
    scriptGate(scripts, "release:bundle", "script-release-bundle"),
    scriptGate(scripts, "release:verify-bundle", "script-release-verify-bundle"),
    scriptGate(scripts, "release:sign-bundle", "script-release-sign-bundle"),
    scriptGate(scripts, "release:verify-signature", "script-release-verify-signature"),
    scriptGate(scripts, "skill:package", "script-skill-package"),
    scriptGate(scripts, "skill:verify-package", "script-skill-verify-package"),
    scriptGate(scripts, "skill:sign-package", "script-skill-sign-package"),
    scriptGate(scripts, "skill:verify-signature", "script-skill-verify-signature"),
    productionRuntimeGate(scripts, "start", "script-start-prod", "node dist/src/server.js"),
    productionRuntimeGate(scripts, "start:cli", "script-start-cli-prod", "node dist/src/index.js"),
    productionRuntimeGate(scripts, "doctor:prod", "script-doctor-prod", "node dist/src/doctor.js"),
    compiledRuntimePresentGate(rootDir),
    compiledRuntimeFreshGate(rootDir),
    skillPackageSourceGate(rootDir),
    agentWalletExecutionAuthorityGate(undefined, requireProductionExecutionEvidence),
    agentWalletCliVersionContractGate(rootDir),
    agentWalletCliDocumentationContractGate(docsDir),
    securityAuditGate(rootDir),
    tokenRegistryCurationGate(rootDir),
    tokenRegistryDetachedSignatureMetadataGate(rootDir),
    tokenRegistryDetachedSignatureVerificationGate(rootDir),
    productionChainSurfaceGate(rootDir),
    docGate(docsDir, "security-threat-model.md", "doc-security-threat-model"),
    docGate(docsDir, "security-review-checklist.md", "doc-security-review-checklist"),
    docGate(docsDir, "security-review-report.md", "doc-security-review-report"),
    docGate(docsDir, "demo-consensys.md", "doc-demo-consensys"),
    docGate(docsDir, "demo-script.md", "doc-demo-script"),
    docGate(docsDir, "controlled-canary-checklist.md", "doc-controlled-canary-checklist"),
    docGate(docsDir, "external-security-review.md", "doc-external-security-review"),
    docGate(docsDir, "windows-install-runbook.md", "doc-windows-runbook"),
    docGate(docsDir, "api-contract.md", "doc-api-contract"),
    docGate(docsDir, "token-registry-governance.md", "doc-token-registry-governance"),
    docGate(docsDir, "external-provider-execution-validation.md", "doc-external-provider-execution-validation"),
    docGate(docsDir, "skill-package-lifecycle.md", "doc-skill-package-lifecycle"),
    docGate(docsDir, "service-fee-design.md", "doc-service-fee-design"),
    docGate(docsDir, "decisions/README.md", "doc-decision-index"),
    docGate(
      docsDir,
      "decisions/0004-service-fee-activation-boundary.md",
      "doc-service-fee-activation-boundary",
    ),
    byokExecutionContractGate(),
    realLiveCanaryEvidenceGate(
      rootDir,
      input.canaryEvidenceDir,
      input.nowUnixSeconds,
      requireProductionExecutionEvidence,
    ),
    {
      id: "independent-security-scan",
      status: "requires-evidence",
      message: "Independent security scan of the exact final bundle requires a separate scan workspace and is intentionally tracked as external evidence.",
    },
    {
      id: "cross-platform-runtime-evidence",
      status: "requires-evidence",
      message: "macOS and Linux runtime evidence requires actual CI or host runs; Windows portable-release evidence is local only.",
    },
  ];

  return {
    ok: gates.every((gate) => gate.status !== "fail"),
    gates,
  };
}

export function agentWalletExecutionAuthorityGate(
  authority: AgentWalletExecutionAuthority = agentWalletExecutionAuthority(),
  required = true,
): ReleaseReadinessGate {
  if (authority.verified) {
    return {
      id: "agent-wallet-execution-authority",
      status: "pass",
      message: "The independently signed complete Agent Wallet bundle manifest is verified.",
    };
  }
  if (!required) {
    return {
      id: "agent-wallet-execution-authority",
      status: "requires-evidence",
      message: "Structural verification excludes Agent Wallet execution authority; production release:check still requires an independently signed complete Agent Wallet bundle manifest.",
    };
  }
  return {
    id: "agent-wallet-execution-authority",
    status: "fail",
    message: authority.blocker ?? agentWalletExecutionAuthorityBlocker,
  };
}

export function realLiveCanaryEvidenceGate(
  rootDir = ".",
  evidenceDir?: string,
  nowUnixSeconds?: number,
  required = true,
): ReleaseReadinessGate {
  if (!required) {
    return {
      id: "real-live-swaps",
      status: "requires-evidence",
      message: "Structural verification excludes wallet-changing canaries; production release:check still requires both artifacts.",
    };
  }
  const result = validateLiveCanaryEvidenceSet({
    rootDir,
    ...(evidenceDir ? { evidenceDir } : {}),
    ...(nowUnixSeconds === undefined ? {} : { nowUnixSeconds }),
  });
  if (result.ok) {
    return {
      id: "real-live-swaps",
      status: "pass",
      message: "Fresh source-bound terminal canary evidence is present for both required sweep modes.",
    };
  }
  return {
    id: "real-live-swaps",
    status: "fail",
    message: `Production release requires two fresh terminal canary artifacts (${result.issueCodes.join(", ")}).`,
  };
}

export function metamaskExtensionIntentContractGate(contract: typeof apiContract = apiContract): ReleaseReadinessGate {
  const requiredFields = [
    "action",
    "sweepMode",
    "sourceChainIds",
    "nativeGasFundingChainIds",
    "minDustUsdPerToken",
    "nativeGasReserveUsd",
    "maxFeePerOperationUsd",
    "slippagePercent",
    "maxSlippagePercent",
    "policyScope",
    "guardModePolicy",
    "previewIntent",
    "skippedDiagnosticCodes",
    "nativeQuoteBinding",
    "nativeExecuteBinding",
    "mustRequireFreshApprovalWhen",
    "executionBoundary",
  ];
  const nativeQuoteBindingFields = [
    "sourceSymbol",
    "destinationSymbol",
    "sourceChainId",
    "destinationChainId",
    "amount",
    "slippagePercent",
  ];
  const nativeExecuteBindingFields = [
    "previewIntentHash",
    "tokenRegistryHash",
    "policyExpiresAtUnixSeconds",
    "sourceChainIds",
    "nativeGasFundingChainIds",
    "sweepMode",
    "maxGasAndFeesUsd",
    "slippagePercent",
    "maxSlippagePercent",
  ];
  const skippedDiagnosticCodes = [
    "risk_not_executable",
    "balance_raw_unavailable",
    "balance_zero_raw",
    "no_quote_insufficient_native_gas",
    "no_quote_agent_wallet_unavailable",
    "no_quote_agent_wallet_timeout",
    "no_quote_agent_wallet_rate_limited",
    "no_quote_agent_wallet_cannot_sell",
    "no_quote_route_unsupported",
    "no_quote_liquidity_unavailable",
    "no_quote_agent_wallet_identity_unverified",
    "no_quote_agent_wallet_validation_failed",
    "no_quote_agent_wallet_amount_validation_failed",
    "no_quote_agent_wallet_source_amount_validation_failed",
    "no_quote_agent_wallet_destination_amount_validation_failed",
    "no_quote_agent_wallet_token_validation_failed",
    "no_quote_agent_wallet_option_validation_failed",
    "no_quote_agent_wallet_route_validation_failed",
    "no_quote_agent_wallet_fee_validation_failed",
    "no_quote_agent_wallet_fee_usd_validation_failed",
    "no_quote_agent_wallet_network_fee_validation_failed",
    "no_quote_agent_wallet_network_fee_amount_validation_failed",
    "no_quote_agent_wallet_network_fee_symbol_validation_failed",
    "no_quote_agent_wallet_network_fee_shape_validation_failed",
    "no_quote_agent_wallet_gas_breakdown_validation_failed",
    "no_quote_agent_wallet_fee_token_validation_failed",
    "no_quote_agent_wallet_slippage_validation_failed",
    "no_quote_agent_wallet_candidate_set_validation_failed",
    "no_quote_agent_wallet_output_validation_failed",
    "no_quote_agent_wallet_quote_expired",
    "no_quote_agent_wallet_quote_handle_missing",
    "no_quote_agent_wallet_command_exception",
    "no_quote_agent_wallet_command_failed",
    "no_quote_agent_wallet_failed",
    "policy_native_reserve_protected",
    "policy_native_gas_top_up",
    "policy_native_gas_top_up_quote_unavailable",
    "policy_native_gas_top_up_funding_reserve",
    "policy_native_gas_top_up_sweep_cap",
    "policy_native_gas_top_up_fee_cap",
    "policy_native_gas_top_up_route_quality",
    "policy_native_gas_top_up_scope",
    "policy_route_quality",
    "unsupported_destination_native",
  ];
  const freshApprovalTriggers = [
    "recipient-allowlist-changed",
    "token-registry-hash-changed",
    "skipped-diagnostic-code-changed",
    "max-executable-quote-delta-exceeded",
    "max-slippage-changed",
    "preview-hash-changed",
  ];
  const schema = contract.schemas.metamaskExtensionDustSweepIntent as unknown;
  if (!isRecord(schema)) {
    return extensionIntentFail("metamaskExtensionDustSweepIntent schema is missing.");
  }
  const required = schema["required"];
  if (!Array.isArray(required) || !requiredFields.every((field) => required.includes(field))) {
    return extensionIntentFail("metamaskExtensionDustSweepIntent required fields are incomplete.");
  }
  const properties = schema["properties"];
  if (!isRecord(properties)) {
    return extensionIntentFail("metamaskExtensionDustSweepIntent properties are missing.");
  }
  if (!constEquals(properties["action"], "metamask.extension.sweepDust")) {
    return extensionIntentFail("metamaskExtensionDustSweepIntent action const changed.");
  }
  if (!constEquals(properties["executionBoundary"], "metamask-agent-wallet")) {
    return extensionIntentFail("metamaskExtensionDustSweepIntent execution boundary changed.");
  }
  if (!refEquals(properties["policyScope"], "#/schemas/sweepPolicyScope")) {
    return extensionIntentFail("metamaskExtensionDustSweepIntent policyScope ref changed.");
  }
  if (!refEquals(properties["guardModePolicy"], "#/schemas/guardModePolicy")) {
    return extensionIntentFail("metamaskExtensionDustSweepIntent guardModePolicy ref changed.");
  }
  if (!refEquals(properties["previewIntent"], "#/schemas/previewIntent")) {
    return extensionIntentFail("metamaskExtensionDustSweepIntent previewIntent ref changed.");
  }
  const skippedDiagnosticItems = isRecord(properties["skippedDiagnosticCodes"])
    ? properties["skippedDiagnosticCodes"]["items"]
    : undefined;
  const skippedDiagnosticEnum = isRecord(skippedDiagnosticItems) ? skippedDiagnosticItems["enum"] : undefined;
  if (
    !Array.isArray(skippedDiagnosticEnum) ||
    !skippedDiagnosticCodes.every((code) => skippedDiagnosticEnum.includes(code))
  ) {
    return extensionIntentFail("metamaskExtensionDustSweepIntent skipped diagnostic codes are incomplete.");
  }
  const nativeQuoteBinding = properties["nativeQuoteBinding"];
  const nativeQuoteBindingRequired = isRecord(nativeQuoteBinding) ? nativeQuoteBinding["required"] : undefined;
  if (
    !Array.isArray(nativeQuoteBindingRequired) ||
    !nativeQuoteBindingFields.every((field) => nativeQuoteBindingRequired.includes(field))
  ) {
    return extensionIntentFail("metamaskExtensionDustSweepIntent native quote binding is incomplete.");
  }
  const nativeExecuteBinding = properties["nativeExecuteBinding"];
  const nativeExecuteBindingRequired = isRecord(nativeExecuteBinding) ? nativeExecuteBinding["required"] : undefined;
  if (
    !Array.isArray(nativeExecuteBindingRequired) ||
    !nativeExecuteBindingFields.every((field) => nativeExecuteBindingRequired.includes(field))
  ) {
    return extensionIntentFail("metamaskExtensionDustSweepIntent native execute binding is incomplete.");
  }
  const nativeExecuteBindingAllOf = isRecord(nativeExecuteBinding) ? nativeExecuteBinding["allOf"] : undefined;
  if (!hasModeAwareNativeExecuteDestinationBinding(nativeExecuteBindingAllOf)) {
    return extensionIntentFail("metamaskExtensionDustSweepIntent native execute destination mode binding is incomplete.");
  }
  const freshApprovalItems = isRecord(properties["mustRequireFreshApprovalWhen"])
    ? properties["mustRequireFreshApprovalWhen"]["items"]
    : undefined;
  const freshApprovalEnum = isRecord(freshApprovalItems) ? freshApprovalItems["enum"] : undefined;
  if (
    !Array.isArray(freshApprovalEnum) ||
    !freshApprovalTriggers.every((trigger) => freshApprovalEnum.includes(trigger))
  ) {
    return extensionIntentFail("metamaskExtensionDustSweepIntent fresh-approval triggers are incomplete.");
  }

  return {
    id: "metamask-extension-intent-contract",
    status: "pass",
    message: "MetaMask Extension dust sweep intent contract is present and bound to Agent Wallet execution.",
  };
}

function extensionIntentFail(message: string): ReleaseReadinessGate {
  return {
    id: "metamask-extension-intent-contract",
    status: "fail",
    message,
  };
}

function constEquals(value: unknown, expected: string): boolean {
  return isRecord(value) && value["const"] === expected;
}

function refEquals(value: unknown, expected: string): boolean {
  return isRecord(value) && value["$ref"] === expected;
}

export function byokExecutionContractGate(
  contract: typeof apiContract = apiContract,
): ReleaseReadinessGate {
  const schema = contract.schemas.agentWalletStatusResponse as unknown;
  if (!isRecord(schema) || !isRecord(schema["properties"])) {
    return byokExecutionContractFail("agentWalletStatusResponse schema is missing.");
  }
  const properties = schema["properties"];
  const requiredProperties = [
    "walletConnected",
    "walletMode",
    "executionBoundary",
    "executionReady",
    "activeAddressFingerprint",
    "mnemonicEncrypted",
    "runtimeUnlockConfigured",
  ];
  if (!requiredProperties.every((property) => isRecord(properties[property]))) {
    return byokExecutionContractFail("agentWalletStatusResponse BYOK fields are incomplete.");
  }
  const activeAddressFingerprint = properties["activeAddressFingerprint"];
  const mnemonicEncrypted = properties["mnemonicEncrypted"];
  const runtimeUnlockConfigured = properties["runtimeUnlockConfigured"];
  const executionBoundary = properties["executionBoundary"];
  if (
    !isRecord(activeAddressFingerprint) ||
    !isRecord(mnemonicEncrypted) ||
    !isRecord(runtimeUnlockConfigured) ||
    !isRecord(executionBoundary)
  ) {
    return byokExecutionContractFail("agentWalletStatusResponse BYOK fields are incomplete.");
  }
  if (
    activeAddressFingerprint["type"] !== "string" ||
    mnemonicEncrypted["type"] !== "boolean" ||
    runtimeUnlockConfigured["type"] !== "boolean"
  ) {
    return byokExecutionContractFail("agentWalletStatusResponse BYOK field types are invalid.");
  }
  const boundary = executionBoundary["enum"];
  if (!Array.isArray(boundary) || !boundary.includes("existing-wallet-local-bounded")) {
    return byokExecutionContractFail("agentWalletStatusResponse does not expose the existing-wallet BYOK boundary.");
  }
  if (["walletAddress", "mnemonic", "password"].some((property) => property in properties)) {
    return byokExecutionContractFail("agentWalletStatusResponse exposes a forbidden BYOK secret or full address field.");
  }
  return {
    id: "byok-execution-contract",
    status: "pass",
    message: "BYOK status contract exposes only safe readiness, encryption, unlock, and address-fingerprint fields.",
  };
}

function byokExecutionContractFail(message: string): ReleaseReadinessGate {
  return { id: "byok-execution-contract", status: "fail", message };
}

function hasModeAwareNativeExecuteDestinationBinding(value: unknown): boolean {
  if (!Array.isArray(value)) {
    return false;
  }
  return value.some((entry) => hasSingleDestinationRequiredFields(entry)) &&
    value.some((entry) => hasPerChainNativeForbiddenFields(entry));
}

function hasSingleDestinationRequiredFields(value: unknown): boolean {
  if (!hasModeConst(value, "single-destination")) {
    return false;
  }
  const thenBlock = isRecord(value) ? value["then"] : undefined;
  const required = isRecord(thenBlock) ? thenBlock["required"] : undefined;
  return Array.isArray(required) &&
    ["destinationChainId", "destinationToken", "destinationAsset", "destinationSymbol"].every((field) => required.includes(field));
}

function hasPerChainNativeForbiddenFields(value: unknown): boolean {
  if (!hasModeConst(value, "per-chain-native")) {
    return false;
  }
  const thenBlock = isRecord(value) ? value["then"] : undefined;
  const notBlock = isRecord(thenBlock) ? thenBlock["not"] : undefined;
  const anyOf = isRecord(notBlock) ? notBlock["anyOf"] : undefined;
  if (!Array.isArray(anyOf)) {
    return false;
  }
  return ["destinationChainId", "destinationToken", "destinationAsset", "destinationSymbol"].every((field) =>
    anyOf.some((entry) => {
      const required = isRecord(entry) ? entry["required"] : undefined;
      return Array.isArray(required) && required.includes(field);
    })
  );
}

function hasModeConst(value: unknown, mode: "single-destination" | "per-chain-native"): boolean {
  const ifBlock = isRecord(value) ? value["if"] : undefined;
  const properties = isRecord(ifBlock) ? ifBlock["properties"] : undefined;
  const sweepMode = isRecord(properties) ? properties["sweepMode"] : undefined;
  return constEquals(sweepMode, mode);
}

function tokenRegistryCurationGate(rootDir: string): ReleaseReadinessGate {
  try {
    const tokens = loadTokenRegistry(join(rootDir, "config", "token-registry.json"));
    const findings = tokenRegistryCurationFindings(tokens);
    if (findings.length === 0) {
      return {
        id: "token-registry-curation",
        status: "pass",
        message: "All shipped token registry entries include curation metadata.",
      };
    }
    return {
      id: "token-registry-curation",
      status: "fail",
      message: `${findings.length} token registry curation finding(s) require governance evidence before release.`,
    };
  } catch {
    return {
      id: "token-registry-curation",
      status: "fail",
      message: "Token registry could not be loaded for release curation checks.",
    };
  }
}

function tokenRegistryDetachedSignatureMetadataGate(rootDir: string): ReleaseReadinessGate {
  const registryPath = join(rootDir, "config", "token-registry.json");
  const signaturePath = `${registryPath}.sig.json`;
  try {
    const rawRegistry = readBoundedRegularFile(registryPath, {
      maxBytes: maxTokenRegistryBytes,
      description: "Token registry file",
    });
    const signature = parseDetachedRegistrySignatureMetadata(readBoundedUtf8File(signaturePath, {
      maxBytes: maxTokenRegistryKeyBytes,
      description: "Token registry signature file",
    }));
    const registrySha256 = createHash("sha256").update(rawRegistry).digest("hex");
    const registryByteLength = rawRegistry.byteLength;
    if (signature.registrySha256 !== registrySha256 || signature.registryByteLength !== registryByteLength) {
      return {
        id: "token-registry-detached-signature-metadata",
        status: "fail",
        message: "Detached token registry signature metadata does not match current registry bytes. Run registry:sign before release.",
      };
    }
    return {
      id: "token-registry-detached-signature-metadata",
      status: "pass",
      message: "Detached token registry signature metadata matches current registry bytes.",
    };
  } catch {
    return {
      id: "token-registry-detached-signature-metadata",
      status: "fail",
      message: "Detached token registry signature metadata could not be checked.",
    };
  }
}

function skillPackageSourceGate(rootDir: string): ReleaseReadinessGate {
  return skillPackageSourceMatchesAllowlist(rootDir)
    ? {
      id: "skill-package-source-allowlist",
      status: "pass",
      message: "Standalone Skill source tree matches the exact reviewed package allowlist.",
    }
    : {
      id: "skill-package-source-allowlist",
      status: "fail",
      message: "Standalone Skill source tree is missing reviewed files or contains unreviewed files.",
    };
}

function tokenRegistryDetachedSignatureVerificationGate(rootDir: string): ReleaseReadinessGate {
  const registryPath = join(rootDir, "config", "token-registry.json");
  const signaturePath = `${registryPath}.sig.json`;
  const publicKeyPath = join(rootDir, "config", "token-registry-public.pem");
  try {
    const rawRegistry = readBoundedRegularFile(registryPath, {
      maxBytes: maxTokenRegistryBytes,
      description: "Token registry file",
    });
    const signatureMetadata = parseDetachedRegistrySignatureMetadata(readBoundedUtf8File(signaturePath, {
      maxBytes: maxTokenRegistryKeyBytes,
      description: "Token registry signature file",
    }));
    const signature = Buffer.from(signatureMetadata.signature, "base64");
    const publicKey = createPublicKey(readBoundedRegularFile(publicKeyPath, {
      maxBytes: maxTokenRegistryKeyBytes,
      description: "Token registry public key file",
    }));
    const signatureIsCanonical = signature.byteLength === 64 &&
      signature.toString("base64") === signatureMetadata.signature;
    const verified = publicKey.asymmetricKeyType === "ed25519" &&
      signatureIsCanonical &&
      verify(null, rawRegistry, publicKey, signature);
    return verified
      ? {
        id: "token-registry-detached-signature-verification",
        status: "pass",
        message: "Detached token registry signature verifies with the shipped Ed25519 public key.",
      }
      : {
        id: "token-registry-detached-signature-verification",
        status: "fail",
        message: "Detached token registry signature does not verify with the shipped Ed25519 public key.",
      };
  } catch {
    return {
      id: "token-registry-detached-signature-verification",
      status: "fail",
      message: "Detached token registry signature or shipped public key could not be verified.",
    };
  }
}

function parseDetachedRegistrySignatureMetadata(rawSignature: string): {
  registrySha256: string;
  registryByteLength: number;
  signature: string;
} {
  const parsed = JSON.parse(rawSignature) as unknown;
  if (
    !isRecord(parsed) ||
    parsed["alg"] !== "ed25519" ||
    typeof parsed["registrySha256"] !== "string" ||
    !/^[a-f0-9]{64}$/.test(parsed["registrySha256"]) ||
    typeof parsed["registryByteLength"] !== "number" ||
    !Number.isSafeInteger(parsed["registryByteLength"]) ||
    parsed["registryByteLength"] < 0 ||
    typeof parsed["signedAtUnixSeconds"] !== "number" ||
    !Number.isSafeInteger(parsed["signedAtUnixSeconds"]) ||
    parsed["signedAtUnixSeconds"] <= 0 ||
    typeof parsed["signature"] !== "string" ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(parsed["signature"])
  ) {
    throw new Error("invalid detached registry signature metadata");
  }
  return {
    registrySha256: parsed["registrySha256"],
    registryByteLength: parsed["registryByteLength"],
    signature: parsed["signature"],
  };
}

function compiledRuntimePresentGate(rootDir: string): ReleaseReadinessGate {
  const requiredFiles = [
    "dist/src/server.js",
    "dist/src/index.js",
    "dist/src/doctor.js",
  ];
  const missing = requiredFiles.filter((path) => !existsSync(join(rootDir, path)));
  return missing.length === 0
    ? {
      id: "compiled-runtime-present",
      status: "pass",
      message: "Compiled release runtime entrypoints are present.",
    }
    : {
      id: "compiled-runtime-present",
      status: "fail",
      message: `Compiled release runtime is missing: ${missing.join(", ")}. Run npm run build before release:check.`,
    };
}

function compiledRuntimeFreshGate(rootDir: string): ReleaseReadinessGate {
  const sourceRoot = join(rootDir, "src");
  const runtimeRoot = join(rootDir, "dist", "src");
  const sourceFiles = listFiles(sourceRoot, ".ts").filter((path) => !path.endsWith(".d.ts"));
  const runtimeFiles = listFiles(runtimeRoot, ".js");
  if (sourceFiles.length === 0) {
    return {
      id: "compiled-runtime-fresh",
      status: "fail",
      message: "No source files were found under src.",
    };
  }
  if (runtimeFiles.length === 0) {
    return {
      id: "compiled-runtime-fresh",
      status: "fail",
      message: "No compiled runtime files were found under dist/src. Run npm run build before release:check.",
    };
  }

  const staleOrMissingRuntime = sourceFiles.filter((sourcePath) => {
    const runtimePath = join(runtimeRoot, relative(sourceRoot, sourcePath).replace(/\.ts$/u, ".js"));
    return !existsSync(runtimePath) || statSync(runtimePath).mtimeMs < statSync(sourcePath).mtimeMs;
  });
  return staleOrMissingRuntime.length === 0
    ? {
      id: "compiled-runtime-fresh",
      status: "pass",
      message: "Every source module has a current compiled runtime counterpart.",
    }
    : {
      id: "compiled-runtime-fresh",
      status: "fail",
      message: "Compiled runtime is missing or older than one or more source modules. Run npm run build before release:check.",
    };
}

function securityAuditGate(rootDir: string): ReleaseReadinessGate {
  const audit = buildSecurityAuditReport({ rootDir });
  if (audit.ok) {
    return {
      id: "security-audit-local",
      status: "pass",
      message: "Local security audit passed.",
    };
  }

  const failedIds = audit.checks
    .filter((check) => check.status === "fail")
    .map((check) => check.id);

  return {
    id: "security-audit-local",
    status: "fail",
    message: `Local security audit failed checks: ${failedIds.join(", ")}`,
  };
}

function readPackageScripts(packageJsonPath: string): Record<string, string> {
  try {
    const parsed = JSON.parse(readBoundedUtf8File(packageJsonPath, {
      maxBytes: maxReleaseMetadataBytes,
      description: "Release package metadata",
    })) as unknown;
    if (isRecord(parsed) && isRecord(parsed["scripts"])) {
      return Object.fromEntries(
        Object.entries(parsed["scripts"]).filter((entry): entry is [string, string] =>
          typeof entry[1] === "string"
        ),
      );
    }
  } catch {
    return {};
  }
  return {};
}

function scriptGate(scripts: Record<string, string>, scriptName: string, id: string): ReleaseReadinessGate {
  return scripts[scriptName]
    ? { id, status: "pass", message: `package.json script ${scriptName} is present.` }
    : { id, status: "fail", message: `package.json script ${scriptName} is missing.` };
}

function productionRuntimeGate(
  scripts: Record<string, string>,
  scriptName: string,
  id: string,
  expectedCommand: string,
): ReleaseReadinessGate {
  const actual = scripts[scriptName];
  if (!actual) {
    return { id, status: "fail", message: `package.json script ${scriptName} is missing.` };
  }
  if (actual !== expectedCommand) {
    return {
      id,
      status: "fail",
      message: `package.json script ${scriptName} must be '${expectedCommand}' for the compiled release runtime.`,
    };
  }
  return {
    id,
    status: "pass",
    message: `package.json script ${scriptName} uses compiled release runtime.`,
  };
}

export function productionChainSurfaceGate(
  rootDir: string,
  contract: typeof apiContract = apiContract,
): ReleaseReadinessGate {
  const expectedIds = [...SUPPORTED_CHAIN_IDS];
  const expectedReadmeLine = `Supported production mainnet chain ids: ${expectedIds.map((chainId) => `\`${chainId}\``).join(", ")}.`;
  try {
    const readme = readBoundedUtf8File(join(rootDir, "README.md"), {
      maxBytes: maxReleaseMetadataBytes,
      description: "Release README",
    });
    const publicIntro = readme.split(/^## Docs$/m, 1)[0] ?? "";
    const listedTestnetIds = [11155111, 59141, 80002, 97, 43113, 421614, 11155420, 84532];
    if (
      !publicIntro.includes(expectedReadmeLine) ||
      !publicIntro.includes("diagnostic testnets; they are not user-selectable in this MVP") ||
      listedTestnetIds.some((chainId) => publicIntro.includes(`\`${chainId}\``)) ||
      publicIntro.includes("testnet variants")
    ) {
      return productionChainSurfaceFail("README production chain surface does not match the supported mainnet allowlist.");
    }
  } catch {
    return productionChainSurfaceFail("README production chain surface could not be checked.");
  }

  if (!numberArraysEqual(contract.supportedProductionChainIds, expectedIds)) {
    return productionChainSurfaceFail("API production chain surface does not match the supported mainnet allowlist.");
  }

  return {
    id: "production-chain-surface",
    status: "pass",
    message: "README and API contract match the supported production mainnet allowlist.",
  };
}

export function agentWalletCliVersionContractGate(rootDir = "."): ReleaseReadinessGate {
  const skillPath = join(rootDir, "skills", "sweep-dust", "SKILL.md");
  try {
    const skill = readBoundedUtf8File(skillPath, {
      maxBytes: 256 * 1024,
      description: "Sweep Dust Skill metadata",
    });
    const versions = [...skill.matchAll(/^\s{2}cliVersion:\s*"([^"]+)"\s*$/gmu)]
      .map((match) => match[1]);
    if (versions.length !== 1 || versions[0] !== REVIEWED_AGENT_WALLET_CLI_VERSION) {
      return {
        id: "agent-wallet-cli-version-contract",
        status: "fail",
        message: "Skill metadata must pin the exact reviewed Agent Wallet CLI version.",
      };
    }
    return {
      id: "agent-wallet-cli-version-contract",
      status: "pass",
      message: `Skill metadata pins reviewed Agent Wallet CLI ${REVIEWED_AGENT_WALLET_CLI_VERSION}.`,
    };
  } catch {
    return {
      id: "agent-wallet-cli-version-contract",
      status: "fail",
      message: "Skill metadata must pin the exact reviewed Agent Wallet CLI version.",
    };
  }
}

export function agentWalletCliDocumentationContractGate(docsDir = "docs"): ReleaseReadinessGate {
  try {
    const runbook = readBoundedUtf8File(join(docsDir, "windows-install-runbook.md"), {
      maxBytes: 512 * 1024,
      description: "Windows install runbook",
    });
    const activeGoal = readBoundedUtf8File(join(docsDir, "goal-v3-agent-wallet-v6.md"), {
      maxBytes: 256 * 1024,
      description: "Active reviewed Agent Wallet CLI goal",
    });
    const securityChecklist = readBoundedUtf8File(join(docsDir, "security-review-checklist.md"), {
      maxBytes: 512 * 1024,
      description: "Active security review checklist",
    });
    const serviceFeeDesign = readBoundedUtf8File(join(docsDir, "service-fee-design.md"), {
      maxBytes: 512 * 1024,
      description: "Active service fee design",
    });
    const legacyCliDecision = readBoundedUtf8File(
      join(docsDir, "decisions", "0003-exact-agent-wallet-cli-version.md"),
      {
        maxBytes: 256 * 1024,
        description: "Legacy Agent Wallet CLI decision",
      },
    );
    const version = REVIEWED_AGENT_WALLET_CLI_VERSION;
    if (
      !runbook.includes("@metamask/agent-wallet")
      || !runbook.includes(`\`${version}\``)
      || !runbook.includes("Node.js `>=22.18`")
      || !activeGoal.includes(`@metamask/agent-wallet\` \`${version}\``)
      || !activeGoal.includes("Node\n`>=22.18`")
      || !securityChecklist.includes(`@metamask/agent-wallet\` \`${version}\``)
      || !serviceFeeDesign.includes(`@metamask/agent-wallet\` \`${version}\``)
      || !legacyCliDecision.includes("Status: Superseded by [ADR 0005]")
    ) {
      return {
        id: "agent-wallet-cli-documentation-contract",
        status: "fail",
        message: `Active installation guidance must match reviewed Agent Wallet ${version} and the Node runtime contract.`,
      };
    }
    return {
      id: "agent-wallet-cli-documentation-contract",
      status: "pass",
      message: `Active installation guidance matches Agent Wallet ${version} and Node >=22.18.`,
    };
  } catch {
    return {
      id: "agent-wallet-cli-documentation-contract",
      status: "fail",
      message: `Active installation guidance must match the reviewed Agent Wallet ${REVIEWED_AGENT_WALLET_CLI_VERSION} and Node runtime contract.`,
    };
  }
}

function productionChainSurfaceFail(message: string): ReleaseReadinessGate {
  return {
    id: "production-chain-surface",
    status: "fail",
    message,
  };
}

function numberArraysEqual(received: readonly number[], expected: readonly number[]): boolean {
  return received.length === expected.length && received.every((value, index) => value === expected[index]);
}
function docGate(docsDir: string, filename: string, id: string): ReleaseReadinessGate {
  return existsSync(join(docsDir, filename))
    ? { id, status: "pass", message: `${filename} is present.` }
    : { id, status: "fail", message: `${filename} is missing.` };
}

function listFiles(dir: string, extension: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        return listFiles(path, extension);
      }
      return entry.isFile() && path.endsWith(extension) ? [path] : [];
    });
  } catch {
    return [];
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
