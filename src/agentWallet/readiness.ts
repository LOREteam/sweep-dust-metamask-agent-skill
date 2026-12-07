import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { readBoundedJsonFile } from "../storage/boundedFile.js";
import { agentWalletRuntimeEnv } from "./byokRuntimeEnv.js";
import { hasEncryptedByokRuntimeUnlock } from "./runtimeUnlock.js";

export interface AgentWalletExecutionReadiness {
  executionReady: boolean;
  blockers: string[];
  executionBoundary: AgentWalletExecutionBoundary;
}

export type AgentWalletExecutionBoundary = "guard-mode" | "existing-wallet-local-bounded";

export const existingWalletLocalRiskAcknowledgment = "I_UNDERSTAND_LOCAL_BYOK_IS_NOT_GUARD_MODE";

/** @deprecated Use existingWalletLocalRiskAcknowledgment. The legacy env name is retained for compatibility. */
export const existingWalletLocalExecuteConsent = existingWalletLocalRiskAcknowledgment;

const evmAddressPattern = /^0x[0-9a-fA-F]{40}$/;
const maxMnemonicMetadataBytes = 256 * 1024;

export function agentWalletExecutionReadiness(
  authenticated: boolean,
  walletMode: string,
  tradingMode: string,
  env: NodeJS.ProcessEnv = process.env,
  mnemonicEncrypted?: string,
): AgentWalletExecutionReadiness {
  const blockers: string[] = [];
  const normalizedWalletMode = walletMode.toLowerCase();
  const normalizedTradingMode = tradingMode.toLowerCase();
  const executionBoundary = agentWalletExecutionBoundary(env);

  if (!authenticated) {
    blockers.push("Agent Wallet is not authenticated");
  }
  if (executionBoundary === "existing-wallet-local-bounded") {
    if (normalizedWalletMode === "server-wallet" || normalizedWalletMode === "server") {
      blockers.push("Sweep Dust requires the existing BYOK wallet that owns the assets.");
    } else if (normalizedWalletMode !== "byok") {
      blockers.push("Wallet mode must be byok for existing-wallet local execution");
    }
    if (normalizedTradingMode === "beast") {
      blockers.push("Trading mode beast is not allowed");
    }
    const encrypted = mnemonicEncrypted === undefined
      ? isByokMnemonicEncryptedOnDisk(env)
      : isTruthyCliField(mnemonicEncrypted);
    if (!encrypted) {
      blockers.push("Sweep Dust execution requires an encrypted BYOK mnemonic");
    }
    if (!hasEncryptedByokRuntimeUnlock(env)) {
      blockers.push("Encrypted BYOK runtime unlock is required for execution");
    }
    if (env["SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT"] !== existingWalletLocalRiskAcknowledgment) {
      blockers.push("Existing-wallet local execution requires an explicit local BYOK risk acknowledgment");
    }
  } else {
    if (normalizedWalletMode !== "server-wallet" && normalizedWalletMode !== "server") {
      blockers.push("Wallet mode must be server-wallet or server");
    }
    if (normalizedTradingMode !== "guard") {
      blockers.push("Trading mode must be guard");
    }
  }

  return {
    executionReady: blockers.length === 0,
    blockers,
    executionBoundary,
  };
}

export function sweepDustByokExecutionReadiness(input: {
  authenticated: boolean;
  walletMode: string;
  tradingMode: string;
  mnemonicEncrypted: boolean | string | undefined;
  activeAddress: string;
  env?: NodeJS.ProcessEnv;
}): AgentWalletExecutionReadiness {
  const env = input.env ?? process.env;
  const normalizedMnemonicEncrypted = typeof input.mnemonicEncrypted === "boolean"
    ? (input.mnemonicEncrypted ? "true" : "false")
    : input.mnemonicEncrypted;
  const readiness = agentWalletExecutionReadiness(
    input.authenticated,
    input.walletMode,
    input.tradingMode,
    {
      ...env,
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
    },
    normalizedMnemonicEncrypted,
  );
  const blockers = [...readiness.blockers];
  const activeAddressValid = evmAddressPattern.test(input.activeAddress);
  const expectedAddress = [
    env["SWEEP_DUST_EXPECTED_BYOK_ADDRESS"],
    env["SWEEP_DUST_USER_ACCOUNT"],
    env["SWEEP_DUST_DEFAULT_RECIPIENT"],
  ].find((candidate): candidate is string => Boolean(candidate?.trim()))?.trim();

  if (!activeAddressValid) {
    blockers.push("Active Agent Wallet address must be a valid 0x-prefixed 40-hex address.");
  }

  if (expectedAddress && !evmAddressPattern.test(expectedAddress)) {
    blockers.push("Expected BYOK address must be a valid 0x-prefixed 40-hex address.");
  } else if (
    expectedAddress &&
    activeAddressValid &&
    input.activeAddress.toLowerCase() !== expectedAddress.toLowerCase()
  ) {
    blockers.push("Expected BYOK address does not match the active Agent Wallet.");
  }

  return {
    executionBoundary: "existing-wallet-local-bounded",
    executionReady: blockers.length === 0,
    blockers,
  };
}

export function isByokMnemonicEncryptedOnDisk(
  env: NodeJS.ProcessEnv = process.env,
  options: {
    useActiveProfile?: boolean;
    cwd?: string;
  } = {},
): boolean {
  try {
    const explicitByokHome = env["SWEEP_DUST_BYOK_MM_HOME"]?.trim();
    const useActiveProfile =
      options.useActiveProfile === true ||
      (env["SWEEP_DUST_RUNTIME_KIND"]?.trim() === "skill-bundled" && !explicitByokHome);
    const profileDir = useActiveProfile
      ? (env["MM_HOME"]?.trim() || env["HOME"]?.trim() || env["USERPROFILE"]?.trim() || homedir())
      : agentWalletRuntimeEnv(env, {
          forceByokProfile: true,
          ...(options.cwd ? { cwd: options.cwd } : {}),
        })["MM_HOME"];
    if (!profileDir) {
      return false;
    }
    const resolvedProfileDir = resolve(options.cwd ?? process.cwd(), profileDir);
    const metamaskDir = join(resolvedProfileDir, ".metamask");
    const metamaskStats = lstatSync(metamaskDir);
    if (!metamaskStats.isDirectory() || metamaskStats.isSymbolicLink()) {
      return false;
    }
    const mnemonicPath = join(realpathSync(metamaskDir), "mnemonic.json");
    const mnemonicStats = lstatSync(mnemonicPath);
    if (!mnemonicStats.isFile() || mnemonicStats.isSymbolicLink()) {
      return false;
    }
    const parsed = readBoundedJsonFile(mnemonicPath, {
      maxBytes: maxMnemonicMetadataBytes,
      description: "MetaMask Agent Wallet mnemonic metadata",
    });
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return false;
    }
    const data = (parsed as { data?: unknown }).data;
    if (typeof data !== "object" || data === null || Array.isArray(data)) {
      return false;
    }
    return isEncryptedByokMnemonicData(data as Record<string, unknown>);
  } catch {
    return false;
  }
}

function isEncryptedByokMnemonicData(data: Record<string, unknown>): boolean {
  if (hasNonEmptyString(data["plaintext"]) || hasNonEmptyString(data["mnemonic"])) {
    return false;
  }
  const encrypted = data["encrypted"];
  if (encrypted === true) {
    return true;
  }
  if (typeof encrypted !== "string" || encrypted.trim().length === 0) {
    return false;
  }
  try {
    const vault = JSON.parse(encrypted) as unknown;
    if (typeof vault !== "object" || vault === null || Array.isArray(vault)) {
      return false;
    }
    const record = vault as Record<string, unknown>;
    return (
      hasNonEmptyString(record["data"]) &&
      hasNonEmptyString(record["iv"]) &&
      hasNonEmptyString(record["salt"])
    );
  } catch {
    return false;
  }
}

function hasNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isTruthyCliField(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized === "true" || normalized === "1" || normalized === "yes";
}

export function agentWalletExecutionBoundary(env: NodeJS.ProcessEnv): AgentWalletExecutionBoundary {
  const configured = env["SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE"]?.trim();
  return configured === "existing-wallet-local-bounded"
    ? "existing-wallet-local-bounded"
    : "guard-mode";
}
