import { SweepDustError } from "../domain/errors.js";
import type { AgentWalletExecuteBinding } from "./gateway.js";
import { isAgentWalletQuoteStrategy } from "./quoteStrategy.js";

const evmAddressPattern = /^0x[0-9a-fA-F]{40}$/u;
const baseExecuteBindingKeys = [
  "executionProvider",
  "allowUneconomicSwaps",
  "maxDustUsdPerToken",
  "maxGasAndFeesUsd",
  "maxSlippagePercent",
  "maxTotalSweepUsd",
  "nativeGasFundingChainIds",
  "nativeGasReserveUsd",
  "policyExpiresAtUnixSeconds",
  "previewIntentHash",
  "quoteStrategy",
  "recipient",
  "serviceFee",
  "slippagePercent",
  "sourceChainIds",
  "sweepMode",
  "tokenPermissions",
  "tokenRegistryHash",
  "userAccount",
] as const;
const singleDestinationExecuteBindingKeys = [
  ...baseExecuteBindingKeys,
  "destinationAsset",
  "destinationChainId",
  "destinationSymbol",
] as const;
const perChainNativeExecuteBindingKeys = [...baseExecuteBindingKeys] as const;
const serviceFeeKeys = ["bps", "capUsd", "enabled", "recipient"] as const;
const tokenPermissionKeys = ["chainId", "maxAmountRaw", "maxUsdValue", "token"] as const;

export function assertAgentWalletExecuteBinding(
  binding: AgentWalletExecuteBinding,
  adapter: "cli" | "native",
): void {
  const label = adapter === "native" ? "Native" : "CLI";
  const sweepMode = binding?.sweepMode;
  const expectedKeys = sweepMode === "per-chain-native"
    ? perChainNativeExecuteBindingKeys
    : singleDestinationExecuteBindingKeys;
  if ((sweepMode !== "single-destination" && sweepMode !== "per-chain-native") || !hasExactKeys(binding, expectedKeys)) {
    throw invalidBinding(`${label} Agent Wallet execute binding has unexpected fields`, adapter);
  }
  if (!isSafeAgentWalletDigest(binding.previewIntentHash)) {
    throw invalidBinding(`${label} Agent Wallet execute binding has an invalid preview intent hash`, adapter);
  }
  if (!isSafeAgentWalletDigest(binding.tokenRegistryHash)) {
    throw invalidBinding(`${label} Agent Wallet execute binding has an invalid token registry hash`, adapter);
  }
  if (!evmAddressPattern.test(binding.userAccount) || !evmAddressPattern.test(binding.recipient)) {
    throw invalidBinding(`${label} Agent Wallet execute binding has an invalid account scope`, adapter);
  }
  if (!Number.isSafeInteger(binding.policyExpiresAtUnixSeconds) || binding.policyExpiresAtUnixSeconds <= 0) {
    throw invalidBinding(`${label} Agent Wallet execute binding has an invalid policy expiry`, adapter);
  }
  if (
    !Array.isArray(binding.sourceChainIds) ||
    binding.sourceChainIds.length === 0 ||
    !binding.sourceChainIds.every((chainId) => Number.isSafeInteger(chainId) && chainId > 0) ||
    new Set(binding.sourceChainIds).size !== binding.sourceChainIds.length ||
    !Array.isArray(binding.nativeGasFundingChainIds) ||
    !binding.nativeGasFundingChainIds.every((chainId) => Number.isSafeInteger(chainId) && chainId > 0) ||
    new Set(binding.nativeGasFundingChainIds).size !== binding.nativeGasFundingChainIds.length
  ) {
    throw invalidBinding(`${label} Agent Wallet execute binding has invalid chain scope`, adapter);
  }
  if (
    binding.sweepMode === "single-destination" &&
    (!Number.isSafeInteger(binding.destinationChainId) || binding.destinationChainId <= 0)
  ) {
    throw invalidBinding(`${label} Agent Wallet execute binding has invalid chain scope`, adapter);
  }
  if (
    !Array.isArray(binding.tokenPermissions) ||
    !binding.tokenPermissions.every((permission) =>
      hasExactKeys(permission, tokenPermissionKeys) &&
      Number.isSafeInteger(permission.chainId) &&
      permission.chainId > 0 &&
      binding.sourceChainIds.includes(permission.chainId) &&
      evmAddressPattern.test(permission.token) &&
      /^\d{1,80}$/u.test(permission.maxAmountRaw) &&
      isSafeAgentWalletHumanAmount(permission.maxUsdValue)
    ) ||
    new Set(binding.tokenPermissions.map((permission) =>
      `${permission.chainId}:${permission.token.toLowerCase()}`
    )).size !== binding.tokenPermissions.length
  ) {
    throw invalidBinding(`${label} Agent Wallet execute binding has invalid asset permissions`, adapter);
  }
  if (
    binding.sweepMode === "single-destination" &&
    (
      (binding.destinationAsset !== "native" && !evmAddressPattern.test(binding.destinationAsset)) ||
      typeof binding.destinationSymbol !== "string" ||
      binding.destinationSymbol.length === 0 ||
      binding.destinationSymbol.length > 32
    )
  ) {
    throw invalidBinding(`${label} Agent Wallet execute binding has invalid asset permissions`, adapter);
  }
  if (
    binding.executionProvider !== "metamask-agent-wallet" ||
    typeof binding.allowUneconomicSwaps !== "boolean" ||
    !hasExactKeys(binding.serviceFee, serviceFeeKeys) ||
    binding.serviceFee.enabled !== false ||
    binding.serviceFee.bps !== "0" ||
    binding.serviceFee.recipient !== null ||
    binding.serviceFee.capUsd !== "0"
  ) {
    throw invalidBinding(`${label} Agent Wallet execute binding has invalid execution economics`, adapter);
  }
  if (
    !isSafeAgentWalletHumanAmount(binding.maxTotalSweepUsd) ||
    !isSafeAgentWalletHumanAmount(binding.maxDustUsdPerToken) ||
    !isSafeAgentWalletHumanAmount(binding.maxGasAndFeesUsd) ||
    !isSafeAgentWalletHumanAmount(binding.nativeGasReserveUsd) ||
    !isSafeAgentWalletHumanAmount(binding.slippagePercent) ||
    !isSafeAgentWalletHumanAmount(binding.maxSlippagePercent) ||
    !isAgentWalletQuoteStrategy(binding.quoteStrategy) ||
    Number(binding.slippagePercent) > 10 ||
    Number(binding.maxSlippagePercent) > 10 ||
    Number(binding.maxSlippagePercent) < Number(binding.slippagePercent)
  ) {
    throw invalidBinding(`${label} Agent Wallet execute binding has invalid bounded values`, adapter);
  }
}

function hasExactKeys(
  value: unknown,
  expected: readonly string[],
): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const keys = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  return keys.length === sortedExpected.length && keys.every((key, index) => key === sortedExpected[index]);
}

export function isSafeAgentWalletHumanAmount(value: string): boolean {
  return /^(?:0|[1-9]\d{0,39})(?:\.\d{1,40})?$/u.test(value);
}

function isSafeAgentWalletDigest(value: string): boolean {
  return /^[a-f0-9]{64}$/u.test(value);
}

function invalidBinding(message: string, adapter: "cli" | "native"): SweepDustError {
  return new SweepDustError(message, "AGENT_WALLET_PARSE_FAILED", {
    adapter,
    field: "executeBinding",
  });
}
