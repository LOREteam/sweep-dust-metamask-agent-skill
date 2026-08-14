import type { HexAddress } from "../domain/types.js";

export interface AgentWalletTestWalletSelectorGateway {
  walletAddress(): Promise<HexAddress>;
  walletList(): Promise<string>;
}

export interface InspectAgentWalletAddressAlignmentInput {
  targetAddress: HexAddress;
  agentWallet: Pick<AgentWalletTestWalletSelectorGateway, "walletAddress" | "walletList">;
}

export interface InspectAgentWalletAddressAlignmentReport {
  listedWalletCount: number;
  targetFoundInAgentWallet: boolean;
  targetActive: boolean;
  recoveryAction: "none" | "select_agent_wallet" | "external_eoa_not_available";
}

export async function inspectAgentWalletAddressAlignment(
  input: InspectAgentWalletAddressAlignmentInput,
): Promise<InspectAgentWalletAddressAlignmentReport> {
  const targetAddress = input.targetAddress.toLowerCase() as HexAddress;
  const activeAddress = (await input.agentWallet.walletAddress()).toLowerCase() as HexAddress;
  const listedAddresses = parseEvmAddresses(await input.agentWallet.walletList());
  const targetFound = listedAddresses.includes(targetAddress);
  const targetActive = activeAddress === targetAddress;

  return {
    listedWalletCount: listedAddresses.length,
    targetFoundInAgentWallet: targetFound,
    targetActive,
    recoveryAction: targetActive
      ? "none"
      : targetFound
        ? "select_agent_wallet"
        : "external_eoa_not_available",
  };
}

export function parseEvmAddresses(value: string): HexAddress[] {
  return [...new Set((value.match(/0x[0-9a-fA-F]{40}/g) ?? [])
    .map((address) => address.toLowerCase() as HexAddress))];
}
