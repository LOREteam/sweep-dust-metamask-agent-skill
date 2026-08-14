import { SweepDustError } from "../domain/errors.js";
import { SUPPORTED_CHAINS } from "./chains.js";

export const METAMASK_AGENT_WALLET_CHAIN_IDS = SUPPORTED_CHAINS.map((chain) => chain.chainId);
export const METAMASK_AGENT_WALLET_BALANCE_CHAIN_IDS = SUPPORTED_CHAINS
  .filter((chain) => chain.agentWalletBalanceDiscoverySafe)
  .map((chain) => chain.chainId);
export const BALANCE_DISCOVERY_UNSUPPORTED_CHAIN_IDS = SUPPORTED_CHAINS
  .filter((chain) => !chain.agentWalletBalanceDiscoverySafe)
  .map((chain) => chain.chainId);
export const METAMASK_AGENT_WALLET_NATIVE_BALANCE_CHAIN_IDS = SUPPORTED_CHAINS
  .filter((chain) => chain.agentWalletNativeBalanceDiscoverySafe)
  .map((chain) => chain.chainId);
export const NATIVE_BALANCE_DISCOVERY_UNSUPPORTED_CHAIN_IDS = SUPPORTED_CHAINS
  .filter((chain) => !chain.agentWalletNativeBalanceDiscoverySafe)
  .map((chain) => chain.chainId);
export const SUPPORTED_CHAIN_IDS = SUPPORTED_CHAINS
  .filter((chain) => chain.executionSafe)
  .map((chain) => chain.chainId);
export const SUPPORTED_CHAIN_ALIASES = SUPPORTED_CHAINS
  .filter((chain) => chain.executionSafe)
  .flatMap((chain) => chain.aliases);
const chainAliases = new Map<string, number>(
  SUPPORTED_CHAINS.filter((chain) => chain.executionSafe).flatMap((chain) =>
    chain.aliases.map((alias) => [normalizeChainSelector(alias), chain.chainId] as const)
  ),
);

export function assertSupportedChainIds(chainIds: number[], field: string): void {
  const unsupported = chainIds.filter((chainId) => !SUPPORTED_CHAIN_IDS.includes(chainId));
  if (unsupported.length === 0) {
    return;
  }

  throw new SweepDustError("Unsupported chain id", "INVARIANT_FAILED", {
    field,
    unsupportedChainIds: unsupported,
    supportedChainIds: SUPPORTED_CHAIN_IDS,
  });
}

export function assertSupportedChainId(chainId: number, field: string): void {
  assertSupportedChainIds([chainId], field);
}

export function validateSupportedChainCatalog(): string[] {
  const findings: string[] = [];
  const chainIds = new Set<number>();
  const aliases = new Set<string>();

  for (const chain of SUPPORTED_CHAINS) {
    if (!Number.isSafeInteger(chain.chainId) || chain.chainId <= 0) {
      findings.push(`Invalid chain id for ${chain.name || "unnamed chain"}`);
      continue;
    }
    if (chainIds.has(chain.chainId)) {
      findings.push(`Duplicate chain id ${chain.chainId}`);
    }
    chainIds.add(chain.chainId);

    if (chain.executionSafe !== true) {
      findings.push(`Chain ${chain.chainId} is not explicitly execution safe`);
    }
    if (typeof chain.agentWalletBalanceDiscoverySafe !== "boolean") {
      findings.push(`Chain ${chain.chainId} is missing Agent Wallet balance discovery coverage metadata`);
    }
    if (typeof chain.agentWalletNativeBalanceDiscoverySafe !== "boolean") {
      findings.push(`Chain ${chain.chainId} is missing Agent Wallet native balance discovery coverage metadata`);
    }
    if (!chain.name.trim()) {
      findings.push(`Chain ${chain.chainId} is missing a name`);
    }
    if (!/^[A-Z][A-Z0-9_]*_RPC_URL$/.test(chain.rpcUrlEnv)) {
      findings.push(`Chain ${chain.chainId} has invalid RPC env key`);
    }
    if (!/^[A-Z0-9]{2,12}$/.test(chain.nativeTokenSymbol)) {
      findings.push(`Chain ${chain.chainId} has invalid native token symbol`);
    }
    if (!/^\d+$/.test(chain.nativeTokenSlip44)) {
      findings.push(`Chain ${chain.chainId} has invalid native token slip44`);
    }
    if (chain.aliases.length === 0) {
      findings.push(`Chain ${chain.chainId} has no aliases`);
    }

    for (const alias of chain.aliases) {
      const normalized = normalizeChainSelector(alias);
      if (!normalized) {
        findings.push(`Chain ${chain.chainId} has an empty alias`);
        continue;
      }
      if (/^\d+$/.test(normalized)) {
        findings.push(`Chain ${chain.chainId} has numeric alias ${alias}`);
      }
      if (aliases.has(normalized)) {
        findings.push(`Duplicate chain alias ${normalized}`);
      }
      aliases.add(normalized);
    }
  }

  return findings;
}

export function parseSupportedSourceChainSelection(
  parts: string[] | undefined,
  fallback: number[],
  field: string,
): number[] {
  if (!parts) {
    return [...fallback];
  }

  const normalized = parts.map((part) => part.trim()).filter((part) => part.length > 0);
  if (normalized.length === 0) {
    throw new SweepDustError("Invalid chain selection", "INVARIANT_FAILED", { field });
  }

  const exclusions = new Set<number>();
  const explicit = new Set<number>();
  let includeAll = false;

  for (const part of normalized) {
    if (part.toLowerCase() === "all" || part.toLowerCase() === "all-supported") {
      includeAll = true;
      continue;
    }
    if (part.startsWith("!")) {
      const excludedChainId = parseSupportedChainSelector(part.slice(1));
      if (excludedChainId === undefined) {
        throw new SweepDustError("Invalid chain selection", "INVARIANT_FAILED", { field, value: part });
      }
      exclusions.add(excludedChainId);
      continue;
    }
    const chainId = parseSupportedChainSelector(part);
    if (chainId !== undefined) {
      explicit.add(chainId);
      continue;
    }
    throw new SweepDustError("Invalid chain selection", "INVARIANT_FAILED", { field, value: part });
  }

  const base = includeAll || (explicit.size === 0 && exclusions.size > 0)
    ? SUPPORTED_CHAIN_IDS
    : [...explicit];
  assertSupportedChainIds([...base, ...exclusions], field);

  const selected = base.filter((chainId) => !exclusions.has(chainId));
  if (selected.length === 0) {
    throw new SweepDustError("Invalid chain selection", "INVARIANT_FAILED", {
      field,
      reason: "Source chain selection is empty after exclusions.",
    });
  }

  return [...new Set(selected)];
}

export function parseSupportedChainId(value: string | number, field: string): number {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new SweepDustError("Invalid positive chain id", "INVARIANT_FAILED", { field, value });
    }
    assertSupportedChainId(value, field);
    return value;
  }

  const chainId = parseSupportedChainSelector(value);
  if (chainId === undefined) {
    throw new SweepDustError("Invalid chain selection", "INVARIANT_FAILED", { field, value });
  }
  assertSupportedChainId(chainId, field);
  return chainId;
}

function parseSupportedChainSelector(value: string): number | undefined {
  const normalized = normalizeChainSelector(value);
  if (/^\d+$/.test(normalized)) {
    return Number(normalized);
  }
  return chainAliases.get(normalized);
}

function normalizeChainSelector(value: string): string {
  return value.trim().toLowerCase().replace(/[\s_-]+/g, "");
}
