import { realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TextDecoder } from "node:util";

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

export interface AgentWalletExecutionAuthorityProvenance {
  source: "installed-signed-bundle";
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
  publicKeyFingerprintSha256: string;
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
  verify(target?: AgentWalletExecutionAuthorityTarget): AgentWalletExecutionAuthority;
}

export interface InstalledAgentWalletExecutionAuthorityConfig {
  bundleRoot: string;
  entryPoint: string;
  manifestPath: string;
  signaturePath: string;
  trustPolicy: AgentWalletExecutionBundleTrustPolicy;
}

const maxInstalledManifestBytes = 4 * 1024 * 1024;
const canonicalEd25519SignatureBytes = 88;

/*
 * Installed proof paths are module-relative and cannot be redirected by env.
 * The external publisher trust root is intentionally absent from this source
 * tree. Supplying it is a separate reviewed build-time change; until then the
 * production provider below cannot return verified:true.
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
  target?: AgentWalletExecutionAuthorityTarget,
  provider: AgentWalletExecutionAuthorityProvider = productionProvider,
): AgentWalletExecutionAuthority {
  return provider.verify(target);
}

export function persistedAgentWalletExecutionAuthorityProvenance(
  authority: AgentWalletExecutionAuthority = agentWalletExecutionAuthority(),
): Omit<AgentWalletExecutionAuthorityProvenance, "entryPoint"> | undefined {
  if (!authority.verified || !authority.provenance) {
    return undefined;
  }
  const { entryPoint: _entryPoint, ...persisted } = authority.provenance;
  return persisted;
}

function createInstalledAgentWalletExecutionAuthorityProvider(
  config: InstalledAgentWalletExecutionAuthorityConfig | undefined,
): AgentWalletExecutionAuthorityProvider {
  return {
    verify(target) {
      if (config === undefined) {
        return unverifiedAuthority();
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
