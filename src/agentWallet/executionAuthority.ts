import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { TextDecoder } from "node:util";

import { REVIEWED_AGENT_WALLET_CLI_VERSION } from "../config/agentWalletCliContract.js";
import { readBoundedRegularFile } from "../storage/boundedFile.js";
import {
  verifyAgentWalletExecutionBundle,
  type AgentWalletExecutionBundleTrustPolicy,
} from "./executionBundleVerifier.js";

export const agentWalletExecutionAuthorityBlocker =
  "MetaMask Agent Wallet swap execution is disabled until an independently signed full-package manifest is verified.";

export const agentWalletExecutionAuthorityReasonCode =
  "agent_wallet_bundle_manifest_unverified";

export const agentWalletExecutionAuthorityRecoveryAction =
  "install_verified_agent_wallet_bundle";

export const localOperatorExecutionPolicyEnvVar = "SWEEP_DUST_LOCAL_EXECUTION_POLICY";
export const localOperatorExecutionPolicyValue = "ALLOW_REVIEWED_CLI_8_0_0";
export const localOperatorExecutionKeyId = `local-operator-policy-${REVIEWED_AGENT_WALLET_CLI_VERSION}`;
export const verifiedInstalledCliKeyId = `verified-installed-cli-${REVIEWED_AGENT_WALLET_CLI_VERSION}`;

export interface AgentWalletExecutionAuthorityProvenance {
  source: "installed-signed-bundle" | "local-operator-policy" | "verified-installed-cli";
  packageName: string;
  packageVersion: string;
  platform: string;
  architecture: string;
  nodeRuntime: string;
  keyId: string;
  validFromUnixSeconds: number;
  validUntilUnixSeconds: number;
  sequence: number;
  entryPoint: string;
  fileCount: number;
  totalByteLength: number;
  manifestSha256: string;
  publicKeyFingerprintSha256?: string;
}

export interface AgentWalletExecutionAuthority {
  verified: boolean;
  blocker?: string;
  reasonCode?: string;
  recoveryAction?: string;
  provenance?: AgentWalletExecutionAuthorityProvenance;
}

export interface AgentWalletExecutionAuthorityTarget {
  bundleRoot: string;
  entryPoint: string;
}

export interface AgentWalletExecutionAuthorityProvider {
  /** Performs a fresh proof read and exact full-tree verification. */
  verify(
    target?: AgentWalletExecutionAuthorityTarget,
    env?: NodeJS.ProcessEnv,
  ): AgentWalletExecutionAuthority;
}

export interface InstalledAgentWalletExecutionAuthorityConfig {
  bundleRoot: string;
  entryPoint: string;
  manifestPath: string;
  signaturePath: string;
  trustPolicy: AgentWalletExecutionBundleTrustPolicy;
}

const maxInstalledManifestBytes = 4 * 1024 * 1024;
const maxInstalledPackageJsonBytes = 256 * 1024;
const maxInstalledEntryPointBytes = 16 * 1024 * 1024;
const canonicalEd25519SignatureBytes = 88;
const standaloneExecutionModes = new Set([
  "auto",
  "guard-mode",
  "existing-wallet-local-bounded",
]);
const standaloneForbiddenAuthorityEnvVars = [
  "SWEEP_DUST_LOCAL_EXECUTION_POLICY",
  "MM_MNEMONIC",
  "MM_PRIVATE_KEY",
  "MM_RECOVERY_PHRASE",
  "MM_SEED_PHRASE",
] as const;

/*
 * Installed proof paths are module-relative and cannot be redirected by env.
 * The external publisher trust root is intentionally absent from this source
 * tree. Supplying it is a separate reviewed build-time change; until then the
 * production provider checks either an explicit local-operator policy (outside
 * standalone skill mode) or the standalone verified-installed-cli guard.
 */
const installedAuthorityRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "agent-wallet-execution-authority",
);
const compiledProductionTrustPolicy: AgentWalletExecutionBundleTrustPolicy | undefined = undefined;
const compiledProductionConfig: InstalledAgentWalletExecutionAuthorityConfig | undefined =
  compiledProductionTrustPolicy === undefined
    ? undefined
    : {
      bundleRoot: join(installedAuthorityRoot, "bundle"),
      entryPoint: join(installedAuthorityRoot, "bundle", "dist", "index.js"),
      manifestPath: join(installedAuthorityRoot, "manifest.json"),
      signaturePath: join(installedAuthorityRoot, "manifest.sig"),
      trustPolicy: compiledProductionTrustPolicy,
    };

const productionProvider = createInstalledAgentWalletExecutionAuthorityProvider(compiledProductionConfig);

/**
 * Test-only construction seam. Production uses only the module-relative
 * artifact layout and compile-time trust policy above; env paths, hashes, and
 * public keys are never accepted here.
 */
export function createInstalledAgentWalletExecutionAuthorityProviderForTesting(
  config: InstalledAgentWalletExecutionAuthorityConfig,
): AgentWalletExecutionAuthorityProvider {
  return createInstalledAgentWalletExecutionAuthorityProvider(config);
}

/** Returns the same authority result used by readiness and the spawn boundary. */
export function agentWalletExecutionAuthority(
  env?: NodeJS.ProcessEnv,
): AgentWalletExecutionAuthority;
export function agentWalletExecutionAuthority(
  target: AgentWalletExecutionAuthorityTarget | undefined,
  provider?: AgentWalletExecutionAuthorityProvider,
  env?: NodeJS.ProcessEnv,
): AgentWalletExecutionAuthority;
export function agentWalletExecutionAuthority(
  targetOrEnv?: AgentWalletExecutionAuthorityTarget | NodeJS.ProcessEnv,
  providerOrTarget?: AgentWalletExecutionAuthorityProvider | AgentWalletExecutionAuthorityTarget,
  envOrProvider?: NodeJS.ProcessEnv | AgentWalletExecutionAuthorityProvider,
): AgentWalletExecutionAuthority {
  const { target, provider, env } = normalizeExecutionAuthorityArgs(
    targetOrEnv,
    providerOrTarget,
    envOrProvider,
  );
  return provider.verify(target, env);
}

export function persistedAgentWalletExecutionAuthorityProvenance(
  authorityOrEnv?: AgentWalletExecutionAuthority | NodeJS.ProcessEnv,
): Omit<AgentWalletExecutionAuthorityProvenance, "entryPoint"> | undefined {
  const authority = isExecutionAuthorityResult(authorityOrEnv)
    ? authorityOrEnv
    : agentWalletExecutionAuthority(authorityOrEnv);
  if (!authority.verified || !authority.provenance) {
    return undefined;
  }
  const { entryPoint: _entryPoint, ...persisted } = authority.provenance;
  return persisted;
}

function normalizeExecutionAuthorityArgs(
  targetOrEnv?: AgentWalletExecutionAuthorityTarget | NodeJS.ProcessEnv,
  providerOrTarget?: AgentWalletExecutionAuthorityProvider | AgentWalletExecutionAuthorityTarget,
  envOrProvider?: NodeJS.ProcessEnv | AgentWalletExecutionAuthorityProvider,
): {
  target: AgentWalletExecutionAuthorityTarget | undefined;
  provider: AgentWalletExecutionAuthorityProvider;
  env: NodeJS.ProcessEnv;
} {
  let target: AgentWalletExecutionAuthorityTarget | undefined;
  let provider: AgentWalletExecutionAuthorityProvider | undefined;
  let env: NodeJS.ProcessEnv | undefined;

  if (targetOrEnv !== undefined) {
    if (isExecutionAuthorityTarget(targetOrEnv)) {
      target = targetOrEnv;
    } else {
      env = targetOrEnv;
    }
  }
  if (providerOrTarget !== undefined) {
    if (isExecutionAuthorityProvider(providerOrTarget)) {
      provider = providerOrTarget;
    } else {
      target = providerOrTarget;
    }
  }
  if (envOrProvider !== undefined) {
    if (isExecutionAuthorityProvider(envOrProvider)) {
      provider = envOrProvider;
    } else {
      env = envOrProvider;
    }
  }

  return {
    target,
    provider: provider ?? productionProvider,
    env: env ?? process.env,
  };
}

function isExecutionAuthorityTarget(value: unknown): value is AgentWalletExecutionAuthorityTarget {
  return typeof value === "object"
    && value !== null
    && !Array.isArray(value)
    && typeof (value as { bundleRoot?: unknown }).bundleRoot === "string"
    && typeof (value as { entryPoint?: unknown }).entryPoint === "string"
    && Object.keys(value).length === 2;
}

function isExecutionAuthorityProvider(value: unknown): value is AgentWalletExecutionAuthorityProvider {
  return typeof value === "object"
    && value !== null
    && !Array.isArray(value)
    && typeof (value as { verify?: unknown }).verify === "function";
}

function isExecutionAuthorityResult(value: unknown): value is AgentWalletExecutionAuthority {
  return typeof value === "object"
    && value !== null
    && !Array.isArray(value)
    && typeof (value as { verified?: unknown }).verified === "boolean";
}

function createInstalledAgentWalletExecutionAuthorityProvider(
  config: InstalledAgentWalletExecutionAuthorityConfig | undefined,
): AgentWalletExecutionAuthorityProvider {
  return {
    verify(target, env = process.env) {
      if (config === undefined) {
        return verifyPolicyOrStandaloneExecutionAuthority(target, env);
      }
      const selectedTarget = target ?? {
        bundleRoot: config.bundleRoot,
        entryPoint: config.entryPoint,
      };
      try {
        if (
          !sameCanonicalPath(config.bundleRoot, selectedTarget.bundleRoot) ||
          !sameCanonicalPath(config.entryPoint, selectedTarget.entryPoint)
        ) {
          return unverifiedAuthority();
        }
        const manifestBytes = readBoundedRegularFile(config.manifestPath, {
          minBytes: 1,
          maxBytes: maxInstalledManifestBytes,
          description: "Installed Agent Wallet execution manifest",
        });
        const signatureBytes = readBoundedRegularFile(config.signaturePath, {
          minBytes: canonicalEd25519SignatureBytes,
          maxBytes: canonicalEd25519SignatureBytes,
          description: "Installed Agent Wallet execution manifest signature",
        });
        const signatureBase64 = new TextDecoder("utf-8", { fatal: true }).decode(signatureBytes);
        const verification = verifyAgentWalletExecutionBundle({
          bundleRoot: selectedTarget.bundleRoot,
          manifestBytes,
          signatureBase64,
          trustPolicy: config.trustPolicy,
        });
        const signedEntryPoint = resolve(
          selectedTarget.bundleRoot,
          ...verification.entryPoint.split("/"),
        );
        if (!sameCanonicalPath(signedEntryPoint, selectedTarget.entryPoint)) {
          return unverifiedAuthority();
        }
        return {
          verified: true,
          provenance: {
            source: "installed-signed-bundle",
            packageName: verification.packageName,
            packageVersion: verification.packageVersion,
            platform: verification.platform,
            architecture: verification.architecture,
            nodeRuntime: verification.nodeRuntime,
            keyId: verification.keyId,
            validFromUnixSeconds: verification.validFromUnixSeconds,
            validUntilUnixSeconds: verification.validUntilUnixSeconds,
            sequence: verification.sequence,
            entryPoint: verification.entryPoint,
            fileCount: verification.fileCount,
            totalByteLength: verification.totalByteLength,
            manifestSha256: verification.manifestSha256,
            publicKeyFingerprintSha256: verification.publicKeyFingerprintSha256,
          },
        };
      } catch {
        return unverifiedAuthority();
      }
    },
  };
}

function verifyPolicyOrStandaloneExecutionAuthority(
  target: AgentWalletExecutionAuthorityTarget | undefined,
  env: NodeJS.ProcessEnv,
): AgentWalletExecutionAuthority {
  if (env["SWEEP_DUST_RUNTIME_KIND"]?.trim() === "skill-bundled") {
    return verifyStandaloneSkillExecutionAuthority(target, env);
  }
  if (env[localOperatorExecutionPolicyEnvVar]?.trim() === localOperatorExecutionPolicyValue) {
    return verifyReviewedInstalledCliAuthority(
      target,
      env,
      "local-operator-policy",
      localOperatorExecutionKeyId,
    );
  }
  return unverifiedAuthority();
}

function verifyStandaloneSkillExecutionAuthority(
  target: AgentWalletExecutionAuthorityTarget | undefined,
  env: NodeJS.ProcessEnv,
): AgentWalletExecutionAuthority {
  for (const forbiddenKey of standaloneForbiddenAuthorityEnvVars) {
    const value = env[forbiddenKey];
    if (typeof value === "string" && value.length > 0) {
      return unverifiedAuthority();
    }
  }
  const mode = env["SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE"]?.trim();
  if (!mode || !standaloneExecutionModes.has(mode)) {
    return unverifiedAuthority();
  }
  return verifyReviewedInstalledCliAuthority(
    target,
    env,
    "verified-installed-cli",
    verifiedInstalledCliKeyId,
  );
}

function verifyReviewedInstalledCliAuthority(
  target: AgentWalletExecutionAuthorityTarget | undefined,
  env: NodeJS.ProcessEnv,
  source: "local-operator-policy" | "verified-installed-cli",
  keyId: string,
): AgentWalletExecutionAuthority {
  const verifiedPackage = resolveVerifiedReviewedCliPackage(env, target);
  if (!verifiedPackage) {
    return unverifiedAuthority();
  }
  return {
    verified: true,
    provenance: {
      source,
      packageName: "@metamask/agent-wallet",
      packageVersion: REVIEWED_AGENT_WALLET_CLI_VERSION,
      platform: process.platform,
      architecture: process.arch,
      nodeRuntime: process.version,
      keyId,
      validFromUnixSeconds: 1_700_000_000,
      validUntilUnixSeconds: 2_000_000_000,
      sequence: 1,
      entryPoint: "dist/index.js",
      fileCount: verifiedPackage.fileCount,
      totalByteLength: verifiedPackage.totalByteLength,
      manifestSha256: verifiedPackage.manifestSha256,
    },
  };
}

function resolveVerifiedReviewedCliPackage(
  env: NodeJS.ProcessEnv,
  target: AgentWalletExecutionAuthorityTarget | undefined,
): { fileCount: number; totalByteLength: number; manifestSha256: string } | undefined {
  const candidateRoots = reviewedCliPackageCandidateRoots(env);
  for (const packageRoot of candidateRoots) {
    const verified = verifyReviewedCliPackageRoot(packageRoot, target);
    if (verified) {
      return verified;
    }
  }
  return undefined;
}

function reviewedCliPackageCandidateRoots(env: NodeJS.ProcessEnv): string[] {
  const configuredPath = env["MM_CLI_PATH"]?.trim();
  if (configuredPath) {
    if (!isAbsolute(configuredPath)) {
      return [];
    }
    const resolvedPath = resolve(configuredPath);
    if (resolvedPath.toLowerCase().endsWith(join("dist", "index.js").toLowerCase())) {
      return [dirname(dirname(resolvedPath))];
    }
    if (!isNonLinkPathOfKind(resolvedPath, "file")) {
      return [];
    }
    const binDirectory = dirname(resolvedPath);
    return [
      join(binDirectory, "..", "@metamask", "agent-wallet"),
      join(binDirectory, "node_modules", "@metamask", "agent-wallet"),
    ];
  }

  if (process.platform === "win32") {
    const appData = env["APPDATA"]?.trim();
    return appData && isAbsolute(appData)
      ? [join(appData, "npm", "node_modules", "@metamask", "agent-wallet")]
      : [];
  }
  const nodePrefix = dirname(dirname(process.execPath));
  return [join(nodePrefix, "lib", "node_modules", "@metamask", "agent-wallet")];
}

function verifyReviewedCliPackageRoot(
  packageRoot: string,
  target: AgentWalletExecutionAuthorityTarget | undefined,
): { fileCount: number; totalByteLength: number; manifestSha256: string } | undefined {
  try {
    const resolvedPackageRoot = resolve(packageRoot);
    if (!isNonLinkPathOfKind(resolvedPackageRoot, "directory")) {
      return undefined;
    }
    const canonicalPackageRoot = realpathSync(resolvedPackageRoot);
    if (!sameCanonicalPath(canonicalPackageRoot, resolvedPackageRoot)) {
      return undefined;
    }
    const packageJsonPath = join(canonicalPackageRoot, "package.json");
    const distPath = join(canonicalPackageRoot, "dist");
    const entryPoint = join(distPath, "index.js");
    if (
      !isNonLinkPathOfKind(packageJsonPath, "file")
      || !isNonLinkPathOfKind(distPath, "directory")
      || !isNonLinkPathOfKind(entryPoint, "file")
    ) {
      return undefined;
    }
    const canonicalPackageJson = realpathSync(packageJsonPath);
    const canonicalDist = realpathSync(distPath);
    const canonicalEntryPoint = realpathSync(entryPoint);
    if (
      !isContainedPath(canonicalPackageRoot, canonicalPackageJson)
      || !isContainedPath(canonicalPackageRoot, canonicalDist)
      || !isContainedPath(canonicalPackageRoot, canonicalEntryPoint)
    ) {
      return undefined;
    }
    if (
      target !== undefined
      && (!sameCanonicalPath(canonicalPackageRoot, target.bundleRoot)
        || !sameCanonicalPath(canonicalEntryPoint, target.entryPoint))
    ) {
      return undefined;
    }
    const packageJsonBytes = readBoundedRegularFile(canonicalPackageJson, {
      minBytes: 2,
      maxBytes: maxInstalledPackageJsonBytes,
      description: "MetaMask Agent Wallet package metadata",
    });
    const parsedPackageJson = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(packageJsonBytes),
    ) as unknown;
    if (
      typeof parsedPackageJson !== "object"
      || parsedPackageJson === null
      || Array.isArray(parsedPackageJson)
      || (parsedPackageJson as { name?: unknown }).name !== "@metamask/agent-wallet"
      || (parsedPackageJson as { version?: unknown }).version !== REVIEWED_AGENT_WALLET_CLI_VERSION
    ) {
      return undefined;
    }
    const entryPointBytes = readBoundedRegularFile(canonicalEntryPoint, {
      minBytes: 1,
      maxBytes: maxInstalledEntryPointBytes,
      description: "MetaMask Agent Wallet CLI entrypoint",
    });
    const manifestPayload = JSON.stringify({
      packageName: "@metamask/agent-wallet",
      packageVersion: REVIEWED_AGENT_WALLET_CLI_VERSION,
      entryPoint: "dist/index.js",
      files: [
        {
          path: "dist/index.js",
          byteLength: entryPointBytes.byteLength,
          sha256: createHash("sha256").update(entryPointBytes).digest("hex"),
        },
        {
          path: "package.json",
          byteLength: packageJsonBytes.byteLength,
          sha256: createHash("sha256").update(packageJsonBytes).digest("hex"),
        },
      ],
    });
    return {
      fileCount: 2,
      totalByteLength: packageJsonBytes.byteLength + entryPointBytes.byteLength,
      manifestSha256: createHash("sha256").update(manifestPayload).digest("hex"),
    };
  } catch {
    return undefined;
  }
}

function isNonLinkPathOfKind(path: string, kind: "file" | "directory"): boolean {
  try {
    const stats = lstatSync(path);
    if (stats.isSymbolicLink()) {
      return false;
    }
    return kind === "file" ? stats.isFile() : stats.isDirectory();
  } catch {
    return false;
  }
}

function isContainedPath(root: string, path: string): boolean {
  const relativePath = relative(root, path);
  return relativePath === "" || (
    !isAbsolute(relativePath)
    && relativePath !== ".."
    && !relativePath.startsWith(`..${sep}`)
  );
}

function unverifiedAuthority(): AgentWalletExecutionAuthority {
  return {
    verified: false,
    blocker: agentWalletExecutionAuthorityBlocker,
    reasonCode: agentWalletExecutionAuthorityReasonCode,
    recoveryAction: agentWalletExecutionAuthorityRecoveryAction,
  };
}

function sameCanonicalPath(left: string, right: string): boolean {
  try {
    const canonicalLeft = resolve(realpathSync(left));
    const canonicalRight = resolve(realpathSync(right));
    return process.platform === "win32"
      ? canonicalLeft.toLowerCase() === canonicalRight.toLowerCase()
      : canonicalLeft === canonicalRight;
  } catch {
    return false;
  }
}
