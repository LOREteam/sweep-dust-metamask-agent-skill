import { describe, expect, it } from "vitest";

import {
  inspectAgentWalletAddressAlignment,
  parseEvmAddresses,
  type AgentWalletTestWalletSelectorGateway,
} from "../src/cli/selectAgentWalletTestWallet.js";

const targetAddress = "0x1111111111111111111111111111111111111111" as const;
const otherAddress = "0x2222222222222222222222222222222222222222" as const;

describe("inspectAgentWalletAddressAlignment", () => {
  it("reports an active operator-provided address", async () => {
    const gateway = fakeGateway({
      activeAddress: targetAddress,
      walletList: `address: ${targetAddress}`,
    });

    await expect(inspectAgentWalletAddressAlignment({ targetAddress, agentWallet: gateway })).resolves.toEqual({
      listedWalletCount: 1,
      targetFoundInAgentWallet: true,
      targetActive: true,
      recoveryAction: "none",
    });
  });

  it("reports a listed but inactive address without changing wallet selection", async () => {
    const gateway = fakeGateway({
      activeAddress: otherAddress,
      walletList: `${otherAddress}\n${targetAddress}`,
    });

    await expect(inspectAgentWalletAddressAlignment({ targetAddress, agentWallet: gateway })).resolves.toEqual({
      listedWalletCount: 2,
      targetFoundInAgentWallet: true,
      targetActive: false,
      recoveryAction: "select_agent_wallet",
    });
  });

  it("fails closed when the address is not available in Agent Wallet", async () => {
    const gateway = fakeGateway({
      activeAddress: otherAddress,
      walletList: otherAddress,
    });

    await expect(inspectAgentWalletAddressAlignment({ targetAddress, agentWallet: gateway })).resolves.toEqual({
      listedWalletCount: 1,
      targetFoundInAgentWallet: false,
      targetActive: false,
      recoveryAction: "external_eoa_not_available",
    });
  });
});

describe("parseEvmAddresses", () => {
  it("extracts unique normalized addresses and ignores malformed values", () => {
    expect(parseEvmAddresses([
      targetAddress.toUpperCase().replace("0X", "0x"),
      targetAddress,
      "0x1234",
      otherAddress,
    ].join("\n"))).toEqual([targetAddress, otherAddress]);
  });
});

function fakeGateway(input: {
  activeAddress: `0x${string}`;
  walletList: string;
}): AgentWalletTestWalletSelectorGateway {
  return {
    async walletAddress() {
      return input.activeAddress;
    },
    async walletList() {
      return input.walletList;
    },
  };
}
