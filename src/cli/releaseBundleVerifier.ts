import { createHash, createPublicKey, verify } from "node:crypto";
import { existsSync, lstatSync, readdirSync } from "node:fs";
import { basename, isAbsolute, join, posix, relative, resolve, sep } from "node:path";

import { readBoundedRegularFile } from "../storage/boundedFile.js";
import {
  releaseArtifactExecutionMode,
  releaseArtifactRequiresExternalAgentWalletAuthority,
  type ReleaseManifest,
} from "./releaseManifest.js";
import { buildReleaseSbomText, releaseSbomFileName } from "./releaseSbom.js";

type ReleaseBundleVerifyStatus = "pass" | "fail";

export interface ReleaseBundleVerifyCheck {
  id: string;
  status: ReleaseBundleVerifyStatus;
  message: string;
}

export interface ReleaseBundleVerifyReport {
  ok: boolean;
  bundleDir: string;
  manifestPath: string;
  fileCount: number;
  checks: ReleaseBundleVerifyCheck[];
}

export interface ReleaseBundleVerifyInput {
  bundleDir: string;
  requireReleaseSbom?: boolean;
  reviewedRootDir?: string;
}

export interface ReleaseBundleVerifyCliInput {
  argv?: string[];
}

const FORBIDDEN_PATH_FRAGMENTS = [
  ".env",
  ".mm-home",
  ".sweep-dust",
  "node_modules",
  ".npm-cache",
  ".playwright-mcp",
  ".release",
  "state.json.lock",
  "state.json.bak",
  ".corrupt-",
  "mnemonic",
  "seed",
  "secret",
] as const;
const FORBIDDEN_REMOVED_RUNTIME_PATHS = [
  "dist/src/config/quotecomparisonproviders.js",
  "dist/src/quotes/externalquoteproviders.js",
  "dist/src/security/externalexecutionvalidation.js",
] as const;

const RELATIVE_RUNTIME_IMPORT_RE =
  /\b(?:import|export)\s+(?:[^'"]*?\s+from\s*)?["'](\.{1,2}\/[^"']+)["']|import\s*\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g;

const SKILL_ROOT_PATH = "skills/sweep-dust";
const SKILL_LAUNCHER_PATH = `${SKILL_ROOT_PATH}/scripts/sweep-dust.mjs`;
const SKILL_RUNTIME_MANIFEST_PATH = `${SKILL_ROOT_PATH}/runtime/runtime-manifest.json`;
const SKILL_PERMISSIONS_PATH = `${SKILL_ROOT_PATH}/permissions.json`;
const REQUIRED_SKILL_RUNTIME_FILES = [
  "runtime/sweep-dust-runtime.mjs",
  "config/token-registry.json",
  "config/token-registry.json.sig.json",
  "config/token-registry-public.pem",
] as const;
const SKILL_REGISTRY_PATH = `${SKILL_ROOT_PATH}/config/token-registry.json`;
const SKILL_REGISTRY_SIGNATURE_PATH = `${SKILL_REGISTRY_PATH}.sig.json`;
const SKILL_REGISTRY_PUBLIC_KEY_PATH = `${SKILL_ROOT_PATH}/config/token-registry-public.pem`;
export const PINNED_TOKEN_REGISTRY_PUBLIC_KEY_SHA256 =
  "d3660710ae22ead36188d343a30bfabc39819eb620cf2ef963e6b28799860a33";
const FORBIDDEN_SKILL_RUNTIME_MARKERS = [
  "https://api.relay.link",
  "src/quotes/externalQuoteProviders.ts",
  "RelayQuoteProvider",
  "JumperQuoteProvider",
  "BungeeQuoteProvider",
] as const;
const REVIEWED_ROOT_COMPARISON_PATHS = [
  `${SKILL_ROOT_PATH}/runtime/sweep-dust-runtime.mjs`,
  SKILL_RUNTIME_MANIFEST_PATH,
  SKILL_REGISTRY_PATH,
  SKILL_REGISTRY_SIGNATURE_PATH,
  SKILL_REGISTRY_PUBLIC_KEY_PATH,
] as const;
const EXPECTED_SKILL_LAUNCHER = "#!/usr/bin/env node\n\nawait import(\"../runtime/sweep-dust-runtime.mjs\");\n";
const maxReleaseManifestBytes = 4 * 1024 * 1024;
const maxReleaseBundleFileBytes = 64 * 1024 * 1024;
const maxReleaseBundleFileCount = 4_096;
const maxReleaseBundleDepth = 32;
const maxReleasePathLength = 512;

interface SkillRuntimeManifestFile {
  path: string;
  byteLength: number;
  sha256: string;
}

interface SkillRuntimeManifest {
  schemaVersion: 1;
  entrypoint: string;
  node: string;
  agentWalletHost: string;
  installTimeExecution: false;
  telemetry: false;
  remoteSweepService: false;
  files: SkillRuntimeManifestFile[];
}

export function verifyReleaseBundle(input: ReleaseBundleVerifyInput): ReleaseBundleVerifyReport {
  const bundleDir = input.bundleDir;
  const manifestPath = join(bundleDir, "release-manifest.json");
  const manifest = readManifest(manifestPath);
  const manifestFiles = manifest?.files ?? [];
  const manifestPaths = manifestFiles.map((file) => file.path);
  const duplicateManifestPaths = manifestPaths.filter((path, index) => manifestPaths.indexOf(path) !== index);
  const actualPaths = existsSync(bundleDir) ? collectBundleFiles(bundleDir) : [];
  const actualPackagedPaths = actualPaths.filter((path) => path !== "release-manifest.json");
  const extraPaths = actualPackagedPaths.filter((path) => !manifestPaths.includes(path));
  const forbiddenManifestPaths = manifestPaths.filter((path) => isForbiddenBundlePath(path));
  const forbiddenExtraPaths = extraPaths.filter((path) => isForbiddenBundlePath(path));
  const unsafeManifestPaths = manifestPaths.filter((path) => !isSafeManifestPath(bundleDir, path));
  const missingPaths = manifestPaths.filter((path) => !actualPackagedPaths.includes(path));
  const byteLengthMismatches = manifestFiles
    .filter((file) => actualPackagedPaths.includes(file.path) && file.byteLength !== readBundleFile(bundleDir, file.path).byteLength)
    .map((file) => file.path);
  const hashMismatches = manifestFiles
    .filter((file) => actualPackagedPaths.includes(file.path) && file.sha256 !== sha256(readBundleFile(bundleDir, file.path)))
    .map((file) => file.path);
  const credentialTextPaths = actualPackagedPaths
    .filter(isPublicReleaseTextPath)
    .filter((path) => bundleTextContainsCredentialMaterial(bundleDir, path));
  const missingRuntimeImports = findMissingRuntimeImports(bundleDir, actualPackagedPaths);
  const skillRuntimeIntegrityIssues = verifySkillRuntimeIntegrity(bundleDir, actualPackagedPaths);
  const skillRuntimeBoundariesValid = verifySkillRuntimeBoundaries(
    bundleDir,
    actualPackagedPaths,
    input.reviewedRootDir,
  );
  const skillLauncherValid = verifySkillLauncher(bundleDir, actualPackagedPaths);
  const skillPermissionsValid = verifySkillPermissions(bundleDir, actualPackagedPaths);
  const skillRegistrySignatureValid = verifyBundledSkillRegistrySignature(bundleDir, actualPackagedPaths);
  const releaseSbomRequired = input.requireReleaseSbom !== false;
  const releaseSbomValid = !releaseSbomRequired || verifyReleaseSbom(bundleDir, manifest, actualPackagedPaths);

  const checks: ReleaseBundleVerifyCheck[] = [
    manifest
      ? { id: "bundle-manifest-present", status: "pass", message: "release-manifest.json is present and readable." }
      : { id: "bundle-manifest-present", status: "fail", message: "release-manifest.json is missing or invalid." },
    duplicateManifestPaths.length === 0
      ? { id: "bundle-manifest-paths-unique", status: "pass", message: "Release manifest paths are unique." }
      : {
        id: "bundle-manifest-paths-unique",
        status: "fail",
        message: `Release manifest contains duplicate paths: ${[...new Set(duplicateManifestPaths)].join(", ")}`,
      },
    extraPaths.length === 0
      ? { id: "bundle-extra-paths", status: "pass", message: "Release bundle contains no files outside release-manifest.json." }
      : { id: "bundle-extra-paths", status: "fail", message: `Release bundle contains extra paths: ${extraPaths.join(", ")}` },
    forbiddenExtraPaths.length === 0
      ? { id: "bundle-forbidden-extra-paths", status: "pass", message: "Release bundle contains no forbidden extra paths." }
      : {
        id: "bundle-forbidden-extra-paths",
        status: "fail",
        message: `Release bundle contains forbidden extra paths: ${forbiddenExtraPaths.join(", ")}`,
      },
    forbiddenManifestPaths.length === 0
      ? {
        id: "bundle-forbidden-manifest-paths",
        status: "pass",
        message: "Release manifest lists no forbidden paths.",
      }
      : {
        id: "bundle-forbidden-manifest-paths",
        status: "fail",
        message: `Release manifest lists forbidden paths: ${forbiddenManifestPaths.join(", ")}`,
      },
    unsafeManifestPaths.length === 0
      ? { id: "bundle-manifest-path-safety", status: "pass", message: "Release manifest paths stay inside the bundle." }
      : {
        id: "bundle-manifest-path-safety",
        status: "fail",
        message: `Release manifest contains unsafe paths: ${unsafeManifestPaths.join(", ")}`,
      },
    missingPaths.length === 0
      ? { id: "bundle-files-present", status: "pass", message: "All manifest files are present in the bundle." }
      : { id: "bundle-files-present", status: "fail", message: `Release bundle is missing files: ${missingPaths.join(", ")}` },
    byteLengthMismatches.length === 0
      ? { id: "bundle-file-byte-lengths", status: "pass", message: "All manifest byte lengths match bundle files." }
      : {
        id: "bundle-file-byte-lengths",
        status: "fail",
        message: `Release bundle files with mismatched byte lengths: ${byteLengthMismatches.join(", ")}`,
      },
    hashMismatches.length === 0
      ? { id: "bundle-file-hashes", status: "pass", message: "All manifest hashes match bundle files." }
      : { id: "bundle-file-hashes", status: "fail", message: `Release bundle files with mismatched hashes: ${hashMismatches.join(", ")}` },
    releaseSbomValid
      ? {
        id: "bundle-release-sbom",
        status: "pass",
        message: releaseSbomRequired
          ? "Release SBOM is deterministic and matches the bundled package lock."
          : "Release SBOM is not applicable to the dependency-free standalone Skill package.",
      }
      : {
        id: "bundle-release-sbom",
        status: "fail",
        message: "Release SBOM is missing, invalid, or does not match the bundled package lock.",
      },
    credentialTextPaths.length === 0
      ? {
        id: "bundle-public-text-no-credential-material",
        status: "pass",
        message: "Release bundle public text files contain no credential-like material.",
      }
      : {
        id: "bundle-public-text-no-credential-material",
        status: "fail",
        message: `Release bundle public text files contain credential-like material: ${credentialTextPaths.join(", ")}`,
      },
    missingRuntimeImports.length === 0
      ? { id: "bundle-runtime-relative-imports", status: "pass", message: "Compiled runtime relative imports resolve inside the bundle." }
      : {
        id: "bundle-runtime-relative-imports",
        status: "fail",
        message: `Compiled runtime files import missing bundle files: ${missingRuntimeImports.join(", ")}`,
      },
    skillRuntimeIntegrityIssues.length === 0
      ? {
        id: "skill-runtime-inner-manifest",
        status: "pass",
        message: "Bundled skill runtime inner manifest and artifact hashes are valid.",
      }
      : {
        id: "skill-runtime-inner-manifest",
        status: "fail",
        message: `Bundled skill runtime integrity failed: ${skillRuntimeIntegrityIssues.join("; ")}`,
      },
    skillRuntimeBoundariesValid
      ? {
        id: "skill-runtime-boundaries",
        status: "pass",
        message: "Bundled skill runtime exactly matches the reviewed local runtime artifact.",
      }
      : {
        id: "skill-runtime-boundaries",
        status: "fail",
        message: "Bundled skill runtime differs from the reviewed local runtime artifact.",
      },
    skillLauncherValid
      ? {
        id: "skill-runtime-launcher",
        status: "pass",
        message: "Bundled Skill launcher is the reviewed local runtime-only entrypoint.",
      }
      : {
        id: "skill-runtime-launcher",
        status: "fail",
        message: "Bundled Skill launcher is missing or differs from the reviewed local runtime-only entrypoint.",
      },
    skillPermissionsValid
      ? {
        id: "skill-runtime-permissions",
        status: "pass",
        message: "Bundled skill permissions preserve the reviewed execution boundary.",
      }
      : {
        id: "skill-runtime-permissions",
        status: "fail",
        message: "Bundled skill permissions are missing, invalid, or weaken the reviewed execution boundary.",
      },
    skillRegistrySignatureValid
      ? {
        id: "skill-registry-signature",
        status: "pass",
        message: "Bundled token registry signature verifies with the shipped Ed25519 public key.",
      }
      : {
        id: "skill-registry-signature",
        status: "fail",
        message: "Bundled token registry, signature, or shipped Ed25519 public key is invalid.",
      },
  ];

  return {
    ok: checks.every((check) => check.status === "pass"),
    bundleDir,
    manifestPath,
    fileCount: manifestFiles.length,
    checks,
  };
}

export function runReleaseBundleVerifyCli(input: ReleaseBundleVerifyCliInput = {}): string {
  const argv = input.argv ?? process.argv.slice(2);
  const { bundleDir, reviewedRootDir } = parseBundleVerifyArgs(argv);
  return `${JSON.stringify(verifyReleaseBundle({
    bundleDir,
    ...(reviewedRootDir ? { reviewedRootDir } : {}),
  }), null, 2)}\n`;
}

function readManifest(manifestPath: string): ReleaseManifest | undefined {
  try {
    const parsed = JSON.parse(readBoundedRegularFile(manifestPath, {
      maxBytes: maxReleaseManifestBytes,
      description: "Release manifest",
    }).toString("utf8")) as unknown;
    return isReleaseManifest(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function verifyReleaseSbom(
  bundleDir: string,
  manifest: ReleaseManifest | undefined,
  packagedPaths: string[],
): boolean {
  if (!manifest || !packagedPaths.includes(releaseSbomFileName)) {
    return false;
  }
  try {
    const expected = Buffer.from(buildReleaseSbomText({
      rootDir: bundleDir,
      generatedAtUnixSeconds: manifest.generatedAtUnixSeconds,
    }), "utf8");
    return readBundleFile(bundleDir, releaseSbomFileName).equals(expected);
  } catch {
    return false;
  }
}

function verifySkillRuntimeIntegrity(bundleDir: string, packagedPaths: string[]): string[] {
  if (!packagedPaths.includes(SKILL_RUNTIME_MANIFEST_PATH)) {
    return ["runtime manifest is missing"];
  }

  const manifest = readSkillRuntimeManifest(join(bundleDir, SKILL_RUNTIME_MANIFEST_PATH));
  if (!manifest) {
    return ["runtime manifest is invalid"];
  }

  const issues: string[] = [];
  const listedPaths = manifest.files.map((file) => file.path);
  const duplicatePaths = listedPaths.filter((path, index) => listedPaths.indexOf(path) !== index);
  const missingRequiredPaths = REQUIRED_SKILL_RUNTIME_FILES.filter((path) => !listedPaths.includes(path));
  const unexpectedPaths = listedPaths.filter(
    (path) => !REQUIRED_SKILL_RUNTIME_FILES.includes(path as (typeof REQUIRED_SKILL_RUNTIME_FILES)[number]),
  );

  if (manifest.entrypoint !== "runtime/sweep-dust-runtime.mjs" || !listedPaths.includes(manifest.entrypoint)) {
    issues.push("entrypoint is not bound to the packaged runtime");
  }
  if (duplicatePaths.length > 0) {
    issues.push(`duplicate paths: ${[...new Set(duplicatePaths)].join(", ")}`);
  }
  if (missingRequiredPaths.length > 0) {
    issues.push(`required files missing from inner manifest: ${missingRequiredPaths.join(", ")}`);
  }
  if (unexpectedPaths.length > 0) {
    issues.push(`unexpected files in inner manifest: ${unexpectedPaths.join(", ")}`);
  }

  for (const file of manifest.files) {
    const packagedPath = `${SKILL_ROOT_PATH}/${file.path}`;
    if (!isSafeSkillRuntimePath(file.path) || isForbiddenBundlePath(packagedPath)) {
      issues.push(`unsafe path: ${file.path}`);
      continue;
    }
    if (!packagedPaths.includes(packagedPath)) {
      issues.push(`packaged file missing: ${file.path}`);
      continue;
    }

    const bytes = readBundleFile(bundleDir, packagedPath);
    if (bytes.byteLength !== file.byteLength) {
      issues.push(`byte length mismatch: ${file.path}`);
    }
    if (sha256(bytes) !== file.sha256) {
      issues.push(`hash mismatch: ${file.path}`);
    }
  }

  return [...new Set(issues)];
}

function verifySkillRuntimeBoundaries(
  bundleDir: string,
  packagedPaths: string[],
  reviewedRootDir?: string,
): boolean {
  const runtimePath = `${SKILL_ROOT_PATH}/runtime/sweep-dust-runtime.mjs`;
  if (!packagedPaths.includes(runtimePath)) {
    return false;
  }
  try {
    const packagedRuntime = readBundleFile(bundleDir, runtimePath);
    const runtimeText = packagedRuntime.toString("utf8");
    if (FORBIDDEN_SKILL_RUNTIME_MARKERS.some((marker) => runtimeText.includes(marker))) {
      return false;
    }
    if (!reviewedRootDir) {
      return true;
    }
    for (const comparisonPath of REVIEWED_ROOT_COMPARISON_PATHS) {
      if (!packagedPaths.includes(comparisonPath)) {
        return false;
      }
      const reviewedPath = resolve(reviewedRootDir, comparisonPath);
      if (!existsSync(reviewedPath)) {
        return false;
      }
      const reviewedBytes = readBoundedRegularFile(reviewedPath, {
        maxBytes: maxReleaseBundleFileBytes,
        description: `Reviewed source artifact (${comparisonPath})`,
      });
      if (!readBundleFile(bundleDir, comparisonPath).equals(reviewedBytes)) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

function verifySkillLauncher(bundleDir: string, packagedPaths: string[]): boolean {
  if (!packagedPaths.includes(SKILL_LAUNCHER_PATH)) {
    return false;
  }
  try {
    return readBundleFile(bundleDir, SKILL_LAUNCHER_PATH).toString("utf8") === EXPECTED_SKILL_LAUNCHER;
  } catch {
    return false;
  }
}

function readSkillRuntimeManifest(path: string): SkillRuntimeManifest | undefined {
  try {
    const parsed = JSON.parse(readBoundedRegularFile(path, {
      maxBytes: maxReleaseManifestBytes,
      description: "Skill runtime manifest",
    }).toString("utf8")) as unknown;
    return isSkillRuntimeManifest(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function isSkillRuntimeManifest(value: unknown): value is SkillRuntimeManifest {
  return (
    isRecord(value) &&
    value["schemaVersion"] === 1 &&
    typeof value["entrypoint"] === "string" &&
    typeof value["node"] === "string" &&
    value["agentWalletHost"] === "metamask-agent-wallet-cli" &&
    value["installTimeExecution"] === false &&
    value["telemetry"] === false &&
    value["remoteSweepService"] === false &&
    Array.isArray(value["files"]) &&
    value["files"].every(isSkillRuntimeManifestFile)
  );
}

function isSkillRuntimeManifestFile(value: unknown): value is SkillRuntimeManifestFile {
  return (
    isRecord(value) &&
    typeof value["path"] === "string" &&
    Number.isSafeInteger(value["byteLength"]) &&
    (value["byteLength"] as number) >= 0 &&
    typeof value["sha256"] === "string" &&
    /^[a-f0-9]{64}$/.test(value["sha256"])
  );
}

function isSafeSkillRuntimePath(path: string): boolean {
  return path.length > 0 && !isAbsolute(path) && !path.includes("\\") && posix.normalize(path) === path && !path.startsWith("../");
}

function verifySkillPermissions(bundleDir: string, packagedPaths: string[]): boolean {
  if (!packagedPaths.includes(SKILL_PERMISSIONS_PATH)) {
    return false;
  }

  try {
    const parsed = JSON.parse(readBundleFile(bundleDir, SKILL_PERMISSIONS_PATH).toString("utf8")) as unknown;
    if (
      !isRecord(parsed) ||
      !isRecord(parsed["filesystem"]) ||
      !isRecord(parsed["environment"]) ||
      !isRecord(parsed["network"]) ||
      !isRecord(parsed["wallet"])
    ) {
      return false;
    }
    const filesystem = parsed["filesystem"];
    const environment = parsed["environment"];
    const network = parsed["network"];
    const wallet = parsed["wallet"];
    return (
      hasExactKeys(parsed, [
        "schemaVersion",
        "runtime",
        "executionMode",
        "installTimeExecution",
        "dynamicDownloads",
        "telemetry",
        "remoteSweepService",
        "filesystem",
        "environment",
        "network",
        "wallet",
        "publicOutputProhibitions",
      ]) &&
      hasExactKeys(filesystem, ["read", "write"]) &&
      hasExactKeys(environment, ["read", "volatileInMemoryOnly", "stripChildEnv"]) &&
      hasExactKeys(network, [
        "metamaskAgentWallet",
        "publicEvmRpc",
        "coingeckoNativePrice",
        "externalEvidence",
        "externalComparisonProviders",
        "thirdPartyExecution",
      ]) &&
      hasExactKeys(wallet, [
        "rawSigning",
        "rawCalldata",
        "rawTransactionRequests",
        "guardModeOrEncryptedByok",
        "quoteHandleExecution",
      ]) &&
      parsed["schemaVersion"] === 1 &&
      parsed["runtime"] === "local-skill-bundle" &&
      parsed["executionMode"] === "guard-mode-execution" &&
      parsed["installTimeExecution"] === false &&
      parsed["dynamicDownloads"] === false &&
      parsed["telemetry"] === false &&
      parsed["remoteSweepService"] === false &&
      matchesExactStringArray(filesystem["read"], [
        "skill:runtime/sweep-dust-runtime.mjs",
        "skill:runtime/runtime-manifest.json",
        "skill:config/token-registry.json",
        "skill:config/token-registry.json.sig.json",
        "skill:config/token-registry-public.pem",
        "skill-state:runtime.env",
        "skill-state:SweepDust/**",
      ]) &&
      matchesExactStringArray(filesystem["write"], [
        "user-app-data:SweepDust/**",
        "xdg-state:sweep-dust/**",
        "skill-state:runtime.env",
      ]) &&
      matchesExactStringArray(environment["read"], [
        "SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE",
        "SWEEP_DUST_HOME",
        "SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY",
        "SWEEP_DUST_PREVIEW_INTENT_SECRET",
        "MM_CLI_PATH",
        "MM_HOME",
      ]) &&
      matchesExactStringArray(environment["volatileInMemoryOnly"], ["MM_PASSWORD"]) &&
      environment["stripChildEnv"] === true &&
      matchesExactStringArray(network["metamaskAgentWallet"], [
        "auth-status",
        "init-show",
        "wallet-address",
        "wallet-balance",
        "token-assets",
        "chains-list",
        "swap-quote",
        "swap-execute",
        "request-watch",
        "swap-status",
      ]) &&
      network["publicEvmRpc"] === "curated-same-chain-readonly-metadata-and-balance" &&
      network["coingeckoNativePrice"] === "curated-mainnet-native-usd-readonly" &&
      network["externalEvidence"] === "explicit-read-only-consent" &&
      network["externalComparisonProviders"] === false &&
      network["thirdPartyExecution"] === false &&
      wallet["rawSigning"] === false &&
      wallet["rawCalldata"] === false &&
      wallet["rawTransactionRequests"] === false &&
      wallet["guardModeOrEncryptedByok"] === true &&
      wallet["quoteHandleExecution"] === "fresh-exact-consent" &&
      matchesExactStringArray(parsed["publicOutputProhibitions"], [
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
      ])
    );
  } catch {
    return false;
  }
}

function hasExactKeys(value: Record<string, unknown>, expected: string[]): boolean {
  const actual = Object.keys(value).sort();
  const required = [...expected].sort();
  return actual.length === required.length && actual.every((key, index) => key === required[index]);
}

function matchesExactStringArray(value: unknown, expected: string[]): boolean {
  return Array.isArray(value) &&
    value.length === expected.length &&
    value.every((entry, index) => typeof entry === "string" && entry === expected[index]);
}

function verifyBundledSkillRegistrySignature(bundleDir: string, packagedPaths: string[]): boolean {
  const required = [
    SKILL_REGISTRY_PATH,
    SKILL_REGISTRY_SIGNATURE_PATH,
    SKILL_REGISTRY_PUBLIC_KEY_PATH,
  ];
  if (!required.every((path) => packagedPaths.includes(path))) {
    return false;
  }
  try {
    const registry = readBundleFile(bundleDir, SKILL_REGISTRY_PATH);
    const signatureArtifact = JSON.parse(
      readBundleFile(bundleDir, SKILL_REGISTRY_SIGNATURE_PATH).toString("utf8"),
    ) as unknown;
    if (
      !isRecord(signatureArtifact) ||
      signatureArtifact["alg"] !== "ed25519" ||
      signatureArtifact["registrySha256"] !== sha256(registry) ||
      signatureArtifact["registryByteLength"] !== registry.byteLength ||
      typeof signatureArtifact["signedAtUnixSeconds"] !== "number" ||
      !Number.isSafeInteger(signatureArtifact["signedAtUnixSeconds"]) ||
      signatureArtifact["signedAtUnixSeconds"] <= 0 ||
      typeof signatureArtifact["signature"] !== "string"
    ) {
      return false;
    }
    const signature = Buffer.from(signatureArtifact["signature"], "base64");
    if (signature.byteLength !== 64 || signature.toString("base64") !== signatureArtifact["signature"]) {
      return false;
    }
    const publicKeyBytes = readBundleFile(bundleDir, SKILL_REGISTRY_PUBLIC_KEY_PATH);
    if (sha256(publicKeyBytes) !== PINNED_TOKEN_REGISTRY_PUBLIC_KEY_SHA256) {
      return false;
    }
    const publicKey = createPublicKey(publicKeyBytes);
    return publicKey.asymmetricKeyType === "ed25519" && verify(null, registry, publicKey, signature);
  } catch {
    return false;
  }
}

function isReleaseManifest(value: unknown): value is ReleaseManifest {
  return (
    isRecord(value) &&
    hasExactKeys(value, [
      "generatedAtUnixSeconds",
      "packageName",
      "packageVersion",
      "executionMode",
      "requiresExternalAgentWalletAuthority",
      "files",
    ]) &&
    Number.isSafeInteger(value["generatedAtUnixSeconds"]) &&
    (value["generatedAtUnixSeconds"] as number) >= 0 &&
    isBoundedManifestString(value["packageName"], 256) &&
    isBoundedManifestString(value["packageVersion"], 128) &&
    value["executionMode"] === releaseArtifactExecutionMode &&
    value["requiresExternalAgentWalletAuthority"] === releaseArtifactRequiresExternalAgentWalletAuthority &&
    Array.isArray(value["files"]) &&
    value["files"].length <= maxReleaseBundleFileCount &&
    value["files"].every(isReleaseManifestFile)
  );
}

function isReleaseManifestFile(value: unknown): value is ReleaseManifest["files"][number] {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["path", "byteLength", "sha256"]) &&
    isBoundedManifestString(value["path"], maxReleasePathLength) &&
    Number.isSafeInteger(value["byteLength"]) &&
    (value["byteLength"] as number) >= 0 &&
    (value["byteLength"] as number) <= maxReleaseBundleFileBytes &&
    typeof value["sha256"] === "string" &&
    /^[a-f0-9]{64}$/.test(value["sha256"])
  );
}

function isBoundedManifestString(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= maxLength;
}

function collectBundleFiles(bundleDir: string): string[] {
  const paths: string[] = [];
  collectFiles(bundleDir, bundleDir, paths, 0);
  return paths.sort();
}

function collectFiles(rootDir: string, dir: string, output: string[], depth: number): void {
  if (depth > maxReleaseBundleDepth) {
    throw new Error("Release bundle directory depth exceeds the bounded limit");
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    const stats = lstatSync(path);
    if (entry.isSymbolicLink() || stats.isSymbolicLink()) {
      throw new Error("Release bundle must not contain symbolic links");
    }
    if (entry.isDirectory()) {
      if (!stats.isDirectory()) {
        throw new Error("Release bundle must contain only regular files and directories");
      }
      collectFiles(rootDir, path, output, depth + 1);
      continue;
    }

    if (entry.isFile()) {
      if (!stats.isFile() || stats.nlink !== 1) {
        throw new Error("Release bundle files must be regular, non-hardlinked files");
      }
      if (output.length >= maxReleaseBundleFileCount + 1) {
        throw new Error("Release bundle file count exceeds the bounded limit");
      }
      output.push(normalizeRelative(rootDir, path));
      continue;
    }
    throw new Error("Release bundle must contain only regular files and directories");
  }
}

function readBundleFile(bundleDir: string, path: string): Buffer {
  const root = `${resolve(bundleDir)}${sep}`;
  const absolutePath = resolve(bundleDir, path);
  if (!absolutePath.startsWith(root)) {
    throw new Error("Release bundle path escapes the bundle root");
  }
  const stats = lstatSync(absolutePath);
  if (!stats.isFile() || stats.isSymbolicLink() || stats.nlink !== 1) {
    throw new Error("Release bundle file must be regular and non-hardlinked");
  }
  return readBoundedRegularFile(absolutePath, {
    maxBytes: maxReleaseBundleFileBytes,
    description: "Release bundle file",
  });
}

function findMissingRuntimeImports(bundleDir: string, packagedPaths: string[]): string[] {
  const packagedPathSet = new Set(packagedPaths);
  const missing: string[] = [];

  for (const path of packagedPaths) {
    if (!path.endsWith(".js")) {
      continue;
    }

    const source = readBundleFile(bundleDir, path).toString("utf8");
    for (const specifier of extractRelativeRuntimeImports(source)) {
      const resolvedPath = resolveRuntimeImportPath(path, specifier);
      if (resolvedPath && !packagedPathSet.has(resolvedPath)) {
        missing.push(`${path} -> ${resolvedPath}`);
      }
    }
  }

  return missing.sort();
}

function extractRelativeRuntimeImports(source: string): string[] {
  const specifiers: string[] = [];
  for (const match of source.matchAll(RELATIVE_RUNTIME_IMPORT_RE)) {
    const specifier = match[1] ?? match[2];
    if (specifier) {
      specifiers.push(specifier);
    }
  }
  return specifiers;
}

function resolveRuntimeImportPath(importerPath: string, specifier: string): string | undefined {
  const resolvedPath = posix.normalize(posix.join(posix.dirname(importerPath), specifier));
  if (resolvedPath.startsWith("../") || resolvedPath === ".." || posix.isAbsolute(resolvedPath)) {
    return undefined;
  }
  if (posix.extname(resolvedPath)) {
    return resolvedPath;
  }
  return `${resolvedPath}.js`;
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function isPublicReleaseTextPath(path: string): boolean {
  const normalized = path.replaceAll("\\", "/").toLowerCase();
  const extension = posix.extname(normalized);
  return normalized === ".env.example" ||
    [".js", ".json", ".md", ".mjs", ".pem", ".ps1", ".ts", ".txt"].includes(extension);
}

function bundleTextContainsCredentialMaterial(bundleDir: string, path: string): boolean {
  const content = readBundleFile(bundleDir, path).toString("utf8");
  return CREDENTIAL_MATERIAL_PATTERNS.some((pattern) => pattern.test(content)) ||
    containsStructuredJwt(content);
}

function containsStructuredJwt(content: string): boolean {
  for (const match of content.matchAll(JWT_CANDIDATE_PATTERN)) {
    const [header] = match[0].split(".");
    if (!header) {
      continue;
    }
    try {
      const parsedHeader = JSON.parse(Buffer.from(header, "base64url").toString("utf8")) as unknown;
      if (
        isRecord(parsedHeader) &&
        (typeof parsedHeader["alg"] === "string" || parsedHeader["typ"] === "JWT")
      ) {
        return true;
      }
    } catch {
      // Dotted source identifiers are expected in compiled JavaScript.
    }
  }
  return false;
}

function isSafeManifestPath(bundleDir: string, path: string): boolean {
  if (isAbsolute(path) || path.includes("\\") || path.split("/").includes("..")) {
    return false;
  }
  const resolvedBundle = resolve(bundleDir);
  const resolvedFile = resolve(bundleDir, path);
  const relativePath = relative(resolvedBundle, resolvedFile);
  return relativePath !== "" && !relativePath.startsWith("..") && !isAbsolute(relativePath);
}

function isForbiddenBundlePath(path: string): boolean {
  const normalized = path.replaceAll("\\", "/").toLowerCase();
  const name = basename(normalized);
  if (FORBIDDEN_REMOVED_RUNTIME_PATHS.includes(normalized as typeof FORBIDDEN_REMOVED_RUNTIME_PATHS[number])) {
    return true;
  }
  if (name.startsWith("~$")) {
    return true;
  }
  if ((name === ".env" || name.startsWith(".env.")) && normalized !== ".env.example") {
    return true;
  }
  if (isPrivateKeyBundlePath(normalized)) {
    return true;
  }
  if (normalized.startsWith("dist/tests/") || normalized === "dist/tests") {
    return true;
  }
  if (normalized.startsWith("docs/") && isDemoArtifactPath(normalized)) {
    return true;
  }
  if (normalized === "docs/agent-progress.md" || normalized.endsWith("/docs/agent-progress.md")) {
    return true;
  }
  return FORBIDDEN_PATH_FRAGMENTS
    .filter((fragment) => fragment !== ".env")
    .some((fragment) => normalized === fragment || normalized.includes(fragment));
}

function isPrivateKeyBundlePath(normalizedPath: string): boolean {
  const name = basename(normalizedPath);
  return /(?:^|[-_.])(?:private|secret)(?:[-_.]|$)/i.test(name) &&
    /\.(?:key|pem|p8|p12)$/i.test(name);
}

function isDemoArtifactPath(normalizedPath: string): boolean {
  return normalizedPath.endsWith(".png") ||
    normalizedPath.endsWith(".jpg") ||
    normalizedPath.endsWith(".jpeg") ||
    normalizedPath.endsWith(".webp") ||
    normalizedPath.endsWith(".gif") ||
    normalizedPath.endsWith(".mp4") ||
    normalizedPath.endsWith(".mov") ||
    normalizedPath.endsWith(".webm") ||
    normalizedPath.endsWith(".log");
}

const CREDENTIAL_MATERIAL_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\bsk_(?:live|test)_[A-Za-z0-9]{16,}\b/,
  /\bwhsec_[A-Za-z0-9]{16,}\b/,
  /\bpreview_[A-Za-z0-9_-]{32,}\b/,
  /\b(?:mnemonic|seed phrase)\s*[:=]\s*[a-z]+(?:\s+[a-z]+){2,}/i,
] as const;
const JWT_CANDIDATE_PATTERN =
  /\b[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}\b/g;

function parseBundleVerifyArgs(argv: string[]): { bundleDir: string; reviewedRootDir?: string } {
  const allowed = new Set(["--bundle", "--root"]);
  const values = new Map<string, string>();
  if (argv.length % 2 !== 0) {
    throw new Error("release bundle verification requires --bundle <path> and optional --root <path>");
  }
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (!flag || !allowed.has(flag) || !value || value.startsWith("--") || values.has(flag)) {
      throw new Error("release bundle verification accepts only unique --bundle <path> and --root <path> arguments");
    }
    values.set(flag, value);
  }
  const bundleDir = values.get("--bundle");
  if (!bundleDir) {
    throw new Error("release bundle verification requires --bundle <path>");
  }
  const reviewedRootDir = values.get("--root");
  return {
    bundleDir,
    ...(reviewedRootDir ? { reviewedRootDir } : {}),
  };
}

function normalizeRelative(rootDir: string, path: string): string {
  return relative(rootDir, path).split(sep).join("/");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
