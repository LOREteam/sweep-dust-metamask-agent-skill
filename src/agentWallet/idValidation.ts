import { SweepDustError } from "../domain/errors.js";

const agentWalletIdPattern = /^[A-Za-z0-9._:-]{1,256}$/;

export function assertSafeAgentWalletId(value: string, field: "quoteId" | "pollingId" | "quoteIds" | "pollingIds"): void {
  const trimmed = value.trim();
  if (trimmed !== value || !agentWalletIdPattern.test(value) || value.startsWith("-")) {
    throw new SweepDustError("Invalid MetaMask Agent Wallet recovery id", "INVARIANT_FAILED", {
      field,
    });
  }
}
