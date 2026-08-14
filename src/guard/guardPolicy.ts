import type { UserSweepRequest } from "../domain/types.js";
import { addDecimalStrings } from "../planner/profitability.js";

export interface GuardModePolicyNotice {
  recommendedOutflowLimitUsd: string;
  tokenRecipientAllowlistAddress: string;
  policyTtlSeconds: number;
  validUntilUnixSeconds: number;
  executableProvider: "metamask-agent-wallet";
  executionProvider: "metamask-agent-wallet";
  serviceFee: {
    enabled: false;
    bps: "0";
    recipient: null;
    capUsd: "0";
  };
  message: string;
}

export function buildGuardModePolicyNotice(request: UserSweepRequest): GuardModePolicyNotice {
  const recommendedOutflowLimitUsd = addDecimalStrings(
    request.maxTotalSweepUsd,
    request.maxGasAndFeesUsd,
  );
  return {
    recommendedOutflowLimitUsd,
    tokenRecipientAllowlistAddress: request.userAccount,
    policyTtlSeconds: request.policyTtlSeconds ?? 3_600,
    validUntilUnixSeconds: request.expiryUnixSeconds,
    executableProvider: "metamask-agent-wallet",
    executionProvider: "metamask-agent-wallet",
    serviceFee: {
      enabled: false,
      bps: "0",
      recipient: null,
      capUsd: "0",
    },
    message: [
      "MetaMask Agent Wallet Guard Mode can ask to edit policy after the first approval.",
      `Set the 24h Outflow Limit to at least ${recommendedOutflowLimitUsd} USD.`,
      `Enable Add recipient to allowlist for ${request.userAccount}.`,
      `Keep the policy TTL bounded to ${request.policyTtlSeconds ?? 3_600} seconds, valid until Unix ${request.expiryUnixSeconds}.`,
      "MetaMask Agent Wallet is the only quote and execution provider in this Preview.",
      "Without that policy change, later approvals may remain blocked even after the first transaction is approved.",
    ].filter((value): value is string => Boolean(value)).join(" "),
  };
}
